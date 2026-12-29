package main

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
	"time"
)

func TestWidgetAssets(t *testing.T) {
	stamp := time.Unix(100, 0).UTC()
	file := &fstest.MapFile{Data: []byte("test content"), ModTime: stamp}
	handler := widgetAssets(http.FileServerFS(fstest.MapFS{"panel.js": file, "panel.css": file, "icon.svg": file, "font.woff2": file}))
	for _, tc := range []struct {
		name, method, path, encoding string
		status                       int
		compressed                   bool
	}{
		{"js", "GET", "panel.js", "br, gzip", 200, true},
		{"css", "GET", "panel.css", "GZip; q=0.5", 200, true},
		{"svg", "GET", "icon.svg", "*", 200, true},
		{"disabled", "GET", "panel.js", "gzip;q=0, *", 200, false},
		{"identity", "GET", "panel.js", "", 200, false},
		{"font", "GET", "font.woff2", "gzip", 200, false},
		{"range", "GET", "panel.js", "gzip", 206, false},
		{"cached", "GET", "panel.js", "gzip", 304, false},
		{"head", "HEAD", "panel.js", "gzip", 200, false},
		{"missing", "GET", "missing.js", "gzip", 404, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(tc.method, "/"+tc.path, nil)
			r.Header.Set("Accept-Encoding", tc.encoding)
			if tc.status == 206 {
				r.Header.Set("Range", "bytes=0-3")
			}
			if tc.status == 304 {
				r.Header.Set("If-Modified-Since", stamp.Format(http.TimeFormat))
			}
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, r)
			res := recorder.Result()
			defer res.Body.Close()
			if res.StatusCode != tc.status || (res.Header.Get("Content-Encoding") == "gzip") != tc.compressed {
				t.Fatalf("status %d headers %v", res.StatusCode, res.Header)
			}
			if tc.path != "font.woff2" && res.Header.Get("Vary") != "Accept-Encoding" {
				t.Fatal("missing Vary")
			}
			var reader io.Reader = res.Body
			if tc.compressed {
				if res.Header.Get("Content-Length") != "" {
					t.Fatal("stale content length")
				}
				gz, err := gzip.NewReader(reader)
				if err != nil {
					t.Fatal(err)
				}
				defer gz.Close()
				reader = gz
			}
			data, err := io.ReadAll(reader)
			if err != nil {
				t.Fatal(err)
			}
			want := "test content"
			switch {
			case tc.status == 404:
				return
			case tc.status == 206:
				want = "test"
			case tc.status == 304 || tc.method == "HEAD":
				want = ""
			}
			if string(data) != want {
				t.Fatalf("got %q", data)
			}
		})
	}
}
