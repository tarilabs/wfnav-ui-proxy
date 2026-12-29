package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestDashboardInjection(t *testing.T) {
	const shell = `<html><body><div id="root"></div><script id="mf-remotes-json"></script></body></html>`
	for _, test := range []struct {
		path, html string
		inject     bool
	}{
		{"/projects/demo?section=workbenches", shell, true},
		{"/develop-train/pipelines/runs/demo", shell, true},
		{"/oauth/start", shell, false},
		{"/login", shell, false},
		{"/projects", strings.Replace(shell, "mf-remotes-json", "other", 1), false},
		{"/projects", strings.Replace(shell, "</body>", injection+"</body>", 1), false},
	} {
		t.Run(test.path, func(t *testing.T) {
			response := &http.Response{
				Request:       httptest.NewRequest("GET", test.path, nil),
				StatusCode:    http.StatusOK,
				Header:        http.Header{"Content-Type": {"text/html; charset=utf-8"}, "Etag": {"old"}},
				Body:          io.NopCloser(strings.NewReader(test.html)),
				ContentLength: int64(len(test.html)),
			}
			if err := injectWidget(response); err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			body, err := io.ReadAll(response.Body)
			if err != nil {
				t.Fatal(err)
			}
			want := test.html
			if test.inject {
				want = strings.Replace(want, "</body>", injection+"</body>", 1)
				if response.Header.Get("ETag") != "" || response.Header.Get("Content-Length") != strconv.Itoa(len(want)) {
					t.Error("stale validators or length")
				}
			}
			if string(body) != want || response.ContentLength != int64(len(want)) {
				t.Error("unexpected shell or length")
			}
		})
	}
}
