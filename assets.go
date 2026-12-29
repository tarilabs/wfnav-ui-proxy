package main

import (
	"compress/gzip"
	"net/http"
	"path"
	"strconv"
	"strings"
)

func acceptsGzip(h http.Header) bool {
	wildcard := false
	for _, line := range h.Values("Accept-Encoding") {
		for _, entry := range strings.Split(line, ",") {
			name, params, weighted := strings.Cut(entry, ";")
			allowed := true
			if weighted {
				key, value, _ := strings.Cut(params, "=")
				q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				allowed = strings.EqualFold(strings.TrimSpace(key), "q") && err == nil && q > 0 && q <= 1
			}
			switch strings.ToLower(strings.TrimSpace(name)) {
			case "gzip":
				return allowed
			case "*":
				wildcard = allowed
			}
		}
	}
	return wildcard
}

// Let FileServer handle conditional requests and errors before starting gzip.
type gzipAssetWriter struct {
	http.ResponseWriter
	compressed *gzip.Writer
}

func (w *gzipAssetWriter) WriteHeader(status int) {
	if status == http.StatusOK {
		w.Header().Del("Content-Length")
		w.Header().Del("Accept-Ranges")
		w.Header().Set("Content-Encoding", "gzip")
		w.compressed = gzip.NewWriter(w.ResponseWriter)
	}
	w.ResponseWriter.WriteHeader(status)
}

func (w *gzipAssetWriter) Write(data []byte) (int, error) {
	if w.compressed != nil {
		return w.compressed.Write(data)
	}
	return w.ResponseWriter.Write(data)
}

func widgetAssets(files http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		switch path.Ext(r.URL.Path) {
		case ".js", ".css", ".svg":
			w.Header().Add("Vary", "Accept-Encoding")
			if r.Method == http.MethodGet && r.Header.Get("Range") == "" && acceptsGzip(r.Header) {
				writer := &gzipAssetWriter{ResponseWriter: w}
				files.ServeHTTP(writer, r)
				if writer.compressed != nil {
					writer.compressed.Close()
				}
				return
			}
		}
		files.ServeHTTP(w, r)
	})
}
