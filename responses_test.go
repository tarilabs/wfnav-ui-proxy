package main

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const dashboardOrigin = "https://dashboard.example.com"

func chatRequest(body string) *http.Request {
	r := httptest.NewRequest("POST", "/__assistant/responses", strings.NewReader(body))
	r.Header.Set("Origin", dashboardOrigin)
	r.Header.Set("Authorization", "Bearer sample-token")
	r.Header.Set("Content-Type", "application/json")
	return r
}

func testHandler(t *testing.T, backend http.HandlerFunc) responsesHandler {
	t.Helper()
	server := httptest.NewTLSServer(backend)
	t.Cleanup(server.Close)
	t.Setenv("LCORE_ORIGIN", server.URL)
	t.Setenv("LCORE_MODEL", "configured")
	t.Setenv("LCORE_TIMEOUT", "5s")
	t.Setenv("LCORE_MERGE_SERVER_TOOLS", "true")
	h := newResponsesHandler(dashboardOrigin)
	h.client.Transport = server.Client().Transport
	return h
}

func TestResponsesStream(t *testing.T) {
	cancelled := make(chan struct{})
	h := testHandler(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.RequestURI() != "/v1/responses" {
			t.Error("wrong target")
		}
		for k, v := range map[string]string{"Authorization": "Bearer sample-token", "Content-Type": "application/json", "Accept": "text/event-stream", "X-LCS-Merge-Server-Tools": "true", "Cookie": "", "MCP-HEADERS": "", "X-Forwarded-Access-Token": ""} {
			if r.Header.Get(k) != v {
				t.Errorf("unexpected %s", k)
			}
		}
		var data map[string]any
		if json.NewDecoder(r.Body).Decode(&data) != nil || len(data) != 5 || data["input"] != "ask" || data["model"] != "configured" || data["previous_response_id"] != "prior" || data["stream"] != true || data["store"] != true {
			t.Error("unexpected payload")
		}
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Write([]byte("data: first\n\n"))
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			close(cancelled)
		case <-time.After(4 * time.Second):
			t.Error("upstream not cancelled")
		}
	})
	proxy := httptest.NewServer(h)
	defer proxy.Close()
	r := chatRequest(`{"input":"ask","previous_response_id":"prior","model":"override","tools":[],"stream":false}`)
	r.RequestURI = ""
	r.URL.Scheme = "http"
	r.URL.Host = strings.TrimPrefix(proxy.URL, "http://")
	for _, name := range []string{"Cookie", "MCP-HEADERS", "X-Forwarded-Access-Token", "X-LCS-Merge-Server-Tools"} {
		r.Header.Set(name, "untrusted")
	}
	res, err := proxy.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	line, err := bufio.NewReader(res.Body).ReadString('\n')
	if err != nil || line != "data: first\n" {
		t.Fatalf("expected first event, status %d", res.StatusCode)
	}
	res.Body.Close()
	select {
	case <-cancelled:
	case <-time.After(2 * time.Second):
		t.Fatal("disconnect did not cancel request")
	}
}

func TestResponsesValidation(t *testing.T) {
	h := responsesHandler{public: dashboardOrigin}
	for _, tc := range []struct {
		key, value string
		status     int
	}{
		{"Authorization", "", 401}, {"Authorization", "Basic x", 401}, {"Authorization", "Bearer x, Bearer y", 401}, {"Origin", "https://other.example.com", 403}, {"Content-Type", "text/plain", 415},
	} {
		r := chatRequest(`{"input":"ask"}`)
		r.Header.Set(tc.key, tc.value)
		r.Header.Set("X-Forwarded-Access-Token", "ignored")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Errorf("%s got %d", tc.key, w.Code)
		}
	}
	duplicate := chatRequest(`{"input":"ask"}`)
	duplicate.Header.Add("Authorization", "Bearer second")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, duplicate)
	if w.Code != 401 {
		t.Errorf("duplicate credentials got %d", w.Code)
	}
	for body, want := range map[string]int{"{}": 400, "bad": 400, strings.Repeat("a", (1<<20)+1): 413} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, chatRequest(body))
		if w.Code != want {
			t.Errorf("unexpected %d", w.Code)
		}
	}
}

func TestResponsesErrors(t *testing.T) {
	for status, want := range map[int]int{401: 401, 403: 403, 429: 429, 307: 502, 200: 502} {
		h := testHandler(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/responses" {
				t.Error("followed redirect")
			}
			w.Header().Set("Location", "/elsewhere")
			http.Error(w, "private detail", status)
		})
		w := httptest.NewRecorder()
		h.ServeHTTP(w, chatRequest(`{"input":"ask"}`))
		if w.Code != want || strings.Contains(w.Body.String(), "private") {
			t.Errorf("backend %d got %d", status, w.Code)
		}
	}
}
