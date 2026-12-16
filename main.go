package main

import (
	"bytes"
	"io"
	"log"
	"mime"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const maxShell = 2 << 20
const injection = `<div id="assistant-root"></div><script defer src="/__assistant/assets/widget.js"></script>`

var (
	rootMarker   = regexp.MustCompile(`(?i)<div\s[^>]*\bid\s*=\s*(?:"root"|'root'|root)(?:\s|>)`)
	remoteMarker = regexp.MustCompile(`(?i)<script\s[^>]*\bid\s*=\s*(?:"mf-remotes-json"|'mf-remotes-json'|mf-remotes-json)(?:\s|>)`)
)

type replayBody struct {
	io.Reader
	io.Closer
}

func injectWidget(response *http.Response) error {
	contentType, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if response.Request.Method != http.MethodGet || response.StatusCode != http.StatusOK ||
		contentType != "text/html" || response.Header.Get("Content-Disposition") != "" ||
		response.Header.Get("Content-Range") != "" || response.ContentLength > maxShell {
		return nil
	}
	if encoding := response.Header.Get("Content-Encoding"); encoding != "" && encoding != "identity" {
		return nil
	}
	path := response.Request.URL.Path
	if strings.HasPrefix(path, "/oauth/") || path == "/login" || path == "/logout" {
		return nil
	}

	prefix, err := io.ReadAll(io.LimitReader(response.Body, maxShell+1))
	if err != nil {
		response.Body.Close()
		return err
	}
	response.Body = replayBody{io.MultiReader(bytes.NewReader(prefix), response.Body), response.Body}
	if len(prefix) > maxShell || bytes.Contains(prefix, []byte("assistant-root")) ||
		!rootMarker.Match(prefix) || !remoteMarker.Match(prefix) {
		return nil
	}
	end := bytes.LastIndex(bytes.ToLower(prefix), []byte("</body>"))
	if end < 0 {
		return nil
	}
	response.Body.Close()
	body := io.MultiReader(bytes.NewReader(prefix[:end]), strings.NewReader(injection), bytes.NewReader(prefix[end:]))
	response.Body = io.NopCloser(body)
	response.ContentLength = int64(len(prefix) + len(injection))
	response.Header.Set("Content-Length", strconv.FormatInt(response.ContentLength, 10))
	for _, header := range []string{"ETag", "Last-Modified", "Content-MD5", "Digest", "Content-Digest", "Repr-Digest", "Accept-Ranges"} {
		response.Header.Del(header)
	}
	return nil
}

func origin(name string) *url.URL {
	value := os.Getenv(name)
	u, err := url.Parse(value)
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") ||
		u.User != nil || (u.Path != "" && u.Path != "/") || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
		log.Fatalf("%s must be an HTTP(S) origin", name)
	}
	u.Path = ""
	return u
}

func main() {
	upstream := origin("DASHBOARD_UPSTREAM")
	assetDir := os.Getenv("WIDGET_ASSETS_DIR")
	if assetDir == "" {
		assetDir = "assets"
	}
	assetRoot, err := os.OpenRoot(assetDir)
	if err != nil {
		log.Fatalf("Open widget assets: %v", err)
	}
	var public *url.URL
	if os.Getenv("DASHBOARD_PUBLIC_ORIGIN") != "" {
		public = origin("DASHBOARD_PUBLIC_ORIGIN")
	}
	proxy := &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.SetURL(upstream)
			request.SetXForwarded()
			if public != nil {
				request.Out.Header.Set("X-Forwarded-Host", public.Host)
				request.Out.Header.Set("X-Forwarded-Proto", public.Scheme)
			}
			accept := request.In.Header.Get("Accept")
			if request.In.Method == http.MethodGet && (accept == "" || strings.Contains(accept, "text/html")) &&
				request.In.Header.Get("Range") == "" && request.In.Header.Get("Upgrade") == "" {
				request.Out.Header.Set("Accept-Encoding", "identity")
			}
		},
		ModifyResponse: injectWidget,
	}

	mux := http.NewServeMux()
	mux.Handle("/__assistant/", http.NotFoundHandler())
	assets := http.StripPrefix("/__assistant/assets", http.FileServerFS(assetRoot.FS()))
	mux.HandleFunc("GET /__assistant/assets/{file}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		assets.ServeHTTP(w, r)
	})
	// Use one pattern for the entire dashboard so its original paths reach the upstream.
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/__assistant/") {
			mux.ServeHTTP(w, r)
			return
		}
		proxy.ServeHTTP(w, r)
	})
	address := os.Getenv("LISTEN_ADDR")
	if address == "" {
		address = ":8080"
	}
	server := &http.Server{Addr: address, Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	log.Printf("Serving on %s with dashboard upstream %s", address, upstream)
	log.Fatal(server.ListenAndServe())
}
