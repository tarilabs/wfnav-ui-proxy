package main

import (
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"time"
)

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
	if os.Getenv("LCORE_ORIGIN") != "" {
		if public == nil {
			log.Fatal("DASHBOARD_PUBLIC_ORIGIN required for chat")
		}
		mux.Handle("POST /__assistant/responses", newResponsesHandler(public.String()))
	}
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
	if cert := os.Getenv("TLS_CERT_FILE"); cert != "" {
		log.Fatal(server.ListenAndServeTLS(cert, os.Getenv("TLS_KEY_FILE")))
	}
	log.Fatal(server.ListenAndServe())
}
