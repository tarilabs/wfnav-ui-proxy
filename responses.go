package main

import (
	"bytes"
	"encoding/json"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type responsesHandler struct {
	public, endpoint, model, mergeTools string
	client                              *http.Client
}

func newResponsesHandler(public string) responsesHandler {
	backend := origin("LCORE_ORIGIN")
	model := strings.TrimSpace(os.Getenv("LCORE_MODEL"))
	timeout, err := time.ParseDuration(os.Getenv("LCORE_TIMEOUT"))
	if err != nil || timeout <= 0 {
		log.Fatal("LCORE_TIMEOUT must be a positive duration")
	}
	merge, err := strconv.ParseBool(os.Getenv("LCORE_MERGE_SERVER_TOOLS"))
	if err != nil {
		log.Fatal("LCORE_MERGE_SERVER_TOOLS must be a boolean")
	}
	if backend.Scheme != "https" || !strings.HasPrefix(public, "https://") || model == "" {
		log.Fatal("Chat requires HTTPS LCORE_ORIGIN and DASHBOARD_PUBLIC_ORIGIN and a nonempty LCORE_MODEL")
	}
	return responsesHandler{
		public:     public,
		endpoint:   backend.String() + "/v1/responses",
		model:      model,
		mergeTools: strconv.FormatBool(merge),
		client: &http.Client{
			Timeout:       timeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// Accept one RFC 6750 bearer credential from the gateway on each request.
var bearer = regexp.MustCompile(`^(?i:Bearer) +([A-Za-z0-9._~+/-]+=*)$`)

type responseRequest struct {
	Input    string `json:"input"`
	Previous string `json:"previous_response_id,omitempty"`
	Model    string `json:"model"`
	Stream   bool   `json:"stream"`
	Store    bool   `json:"store"`
}

func (h responsesHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	auth := bearer.FindStringSubmatch(r.Header.Get("Authorization"))
	if len(r.Header.Values("Authorization")) != 1 || auth == nil {
		http.Error(w, "Authentication required", 401)
		return
	}
	if len(r.Header.Values("Origin")) != 1 || r.Header.Get("Origin") != h.public {
		http.Error(w, "Invalid origin", 403)
		return
	}
	if media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); media != "application/json" {
		http.Error(w, "Expected JSON", 415)
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		if _, tooLarge := err.(*http.MaxBytesError); tooLarge {
			http.Error(w, "Request exceeds 1 MiB", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "Cannot read request", http.StatusBadRequest)
		}
		return
	}
	var payload responseRequest
	if json.Unmarshal(data, &payload) != nil || strings.TrimSpace(payload.Input) == "" {
		http.Error(w, "Invalid request", 400)
		return
	}
	payload.Model, payload.Stream, payload.Store = h.model, true, true
	body, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, h.endpoint, bytes.NewReader(body))
	if err != nil {
		http.Error(w, "Invalid backend configuration", 500)
		return
	}
	req.Header.Set("Authorization", "Bearer "+auth[1])
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("X-LCS-Merge-Server-Tools", h.mergeTools)
	res, err := h.client.Do(req)
	if err != nil {
		if os.IsTimeout(err) {
			http.Error(w, "Lightspeed timed out", 504)
			return
		}
		http.Error(w, "Lightspeed unavailable", 502)
		return
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 && res.StatusCode <= 599 {
		http.Error(w, http.StatusText(res.StatusCode), res.StatusCode)
		return
	}
	media, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if res.StatusCode != 200 || media != "text/event-stream" {
		http.Error(w, "Expected a Lightspeed stream", 502)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	controller := http.NewResponseController(w)
	if controller.Flush() != nil {
		return
	}
	buf := make([]byte, 32*1024)
	for {
		n, err := res.Body.Read(buf)
		if n > 0 {
			if _, writeErr := w.Write(buf[:n]); writeErr != nil || controller.Flush() != nil {
				return
			}
		}
		if err != nil {
			return
		}
	}
}
