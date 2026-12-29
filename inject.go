package main

import (
	"bytes"
	"io"
	"mime"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

const maxShell = 2 << 20
const injection = `<div id="assistant-root"></div><script type="module" src="/__assistant/assets/widget.js"></script>`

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
