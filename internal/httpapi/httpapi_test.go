package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/hamologist/rps-backend/internal/clock"
	"github.com/hamologist/rps-backend/internal/rules"
	"github.com/hamologist/rps-backend/internal/store"
)

func newServer(t *testing.T, origins ...string) (*httptest.Server, *store.Store) {
	t.Helper()
	srv, st, _ := newServerWithClock(t, origins...)
	return srv, st
}

func newServerWithClock(t *testing.T, origins ...string) (*httptest.Server, *store.Store, *clock.Fake) {
	t.Helper()
	clk := clock.NewFake(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
	st, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "api.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	srv := httptest.NewServer(New(Options{
		Store:          st,
		Clock:          clk,
		Logger:         slog.New(slog.NewTextHandler(io.Discard, nil)),
		AllowedOrigins: origins,
	}))
	t.Cleanup(srv.Close)
	return srv, st, clk
}

func post(t *testing.T, url, body string) (*http.Response, map[string]any) {
	t.Helper()
	resp, err := http.Post(url, "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp, out
}

func errCode(body map[string]any) string {
	e, _ := body["error"].(map[string]any)
	code, _ := e["code"].(string)
	return code
}

func TestCreatePlayer(t *testing.T) {
	srv, _ := newServer(t)
	resp, body := post(t, srv.URL+"/players", `{"username":"  hamologist  ","extra":1}`)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status %d %v", resp.StatusCode, body)
	}
	disc := int(body["discriminator"].(float64))
	if !regexp.MustCompile(`^hamologist#\d{4}$`).MatchString(body["display_name"].(string)) || disc < 0 || disc > 9999 {
		t.Fatalf("body %v", body)
	}
	if body["id"] == "" || len(body["secret"].(string)) != 43 {
		t.Fatalf("body %v", body)
	}
}

func TestCreatePlayerValidation(t *testing.T) {
	srv, _ := newServer(t)
	for _, tc := range []struct {
		body, code string
	}{
		{`{"username":""}`, "invalid_username"},
		{`{"username":"   "}`, "invalid_username"},
		{`{}`, "invalid_username"},
		{`{"username":"has space"}`, "invalid_username"},
		{`{"username":"emoji😀"}`, "invalid_username"},
		{`{"username":"` + strings.Repeat("a", 33) + `"}`, "invalid_username"},
		{`{"username":`, "bad_request"},
		{`not json`, "bad_request"},
		{`{"username":"` + strings.Repeat("a", 5000) + `"}`, "bad_request"},
	} {
		resp, body := post(t, srv.URL+"/players", tc.body)
		if resp.StatusCode != http.StatusBadRequest || errCode(body) != tc.code {
			t.Errorf("%.40s: status %d body %v", tc.body, resp.StatusCode, body)
		}
	}
	resp, body := post(t, srv.URL+"/players", `{"username":"`+strings.Repeat("a", 32)+`"}`)
	if resp.StatusCode != http.StatusCreated {
		t.Errorf("32 chars: %d %v", resp.StatusCode, body)
	}
}

func TestCreateGame(t *testing.T) {
	srv, st := newServer(t)
	_, p := post(t, srv.URL+"/players", `{"username":"host"}`)
	id, secret := p["id"].(string), p["secret"].(string)

	for _, body := range []string{
		`{"player_id":"` + id + `","player_secret":"wrong"}`,
		`{"player_id":"nope","player_secret":"` + secret + `"}`,
		`{}`,
	} {
		resp, out := post(t, srv.URL+"/games", body)
		if resp.StatusCode != http.StatusUnauthorized || errCode(out) != "invalid_credentials" {
			t.Errorf("%s: %d %v", body, resp.StatusCode, out)
		}
	}

	resp, out := post(t, srv.URL+"/games", `{"player_id":"`+id+`","player_secret":"`+secret+`"}`)
	if resp.StatusCode != http.StatusCreated || out["id"] == "" || len(out["secret"].(string)) != 43 {
		t.Fatalf("%d %v", resp.StatusCode, out)
	}
	g, err := st.GetGame(context.Background(), out["id"].(string))
	if err != nil || g.HostPlayerID != id || g.Status != "WAITING_FOR_GUEST_TO_JOIN" || g.GameState != "WAITING_FOR_MOVES" {
		t.Fatalf("game %+v %v", g, err)
	}
	if !store.VerifySecret(out["secret"].(string), g.SecretHash) {
		t.Fatal("game secret does not verify")
	}
}

func TestVerifyPlayer(t *testing.T) {
	srv, st, clk := newServerWithClock(t)
	_, p := post(t, srv.URL+"/players", `{"username":"alice"}`)
	id, secret := p["id"].(string), p["secret"].(string)

	for _, body := range []string{
		`{"player_id":"` + id + `","player_secret":"wrong"}`,
		`{"player_id":"nope","player_secret":"` + secret + `"}`,
		`{}`,
	} {
		resp, out := post(t, srv.URL+"/players/verify", body)
		if resp.StatusCode != http.StatusUnauthorized || errCode(out) != "invalid_credentials" {
			t.Errorf("%s: %d %v", body, resp.StatusCode, out)
		}
	}
	if resp, out := post(t, srv.URL+"/players/verify", `{`); resp.StatusCode != http.StatusBadRequest || errCode(out) != "bad_request" {
		t.Errorf("malformed: %d %v", resp.StatusCode, out)
	}

	clk.Advance(time.Hour)
	resp, out := post(t, srv.URL+"/players/verify", `{"player_id":"`+id+`","player_secret":"`+secret+`"}`)
	if resp.StatusCode != http.StatusOK || out["id"] != id || out["display_name"] != p["display_name"] ||
		out["discriminator"] != p["discriminator"] {
		t.Fatalf("%d %v", resp.StatusCode, out)
	}
	if _, leaked := out["secret"]; leaked {
		t.Fatalf("response leaks secret: %v", out)
	}
	got, err := st.GetPlayer(context.Background(), id)
	if err != nil || !got.LastActiveAt.Equal(clk.Now()) {
		t.Fatalf("last_active_at %v, want %v (err %v)", got.LastActiveAt, clk.Now(), err)
	}

	// An expired (deleted) player no longer verifies.
	if err := st.DeletePlayer(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	resp, out = post(t, srv.URL+"/players/verify", `{"player_id":"`+id+`","player_secret":"`+secret+`"}`)
	if resp.StatusCode != http.StatusUnauthorized || errCode(out) != "invalid_credentials" {
		t.Fatalf("deleted player: %d %v", resp.StatusCode, out)
	}
}

func TestVerifyGame(t *testing.T) {
	ctx := context.Background()
	srv, st, clk := newServerWithClock(t)
	_, host := post(t, srv.URL+"/players", `{"username":"alice"}`)
	_, guest := post(t, srv.URL+"/players", `{"username":"bob"}`)
	hostID, guestID := host["id"].(string), guest["id"].(string)
	_, created := post(t, srv.URL+"/games", `{"player_id":"`+hostID+`","player_secret":"`+host["secret"].(string)+`"}`)
	id, secret := created["id"].(string), created["secret"].(string)
	valid := `{"game_id":"` + id + `","game_secret":"` + secret + `"}`

	// expectOK checks for a 200 with exactly the three documented fields.
	expectOK := func(status string, hostName any) {
		t.Helper()
		resp, out := post(t, srv.URL+"/games/verify", valid)
		want := map[string]any{"id": id, "status": status, "host_display_name": hostName}
		if resp.StatusCode != http.StatusOK || !reflect.DeepEqual(out, want) {
			t.Fatalf("%d %v, want 200 %v", resp.StatusCode, out, want)
		}
	}
	// Every rejection must be identical, so that it doesn't reveal which
	// games exist.
	expectRejected := func(name, body string) {
		t.Helper()
		resp, out := post(t, srv.URL+"/games/verify", body)
		want := map[string]any{"error": map[string]any{
			"code": "invalid_game_credentials", "message": "invalid game credentials",
		}}
		if resp.StatusCode != http.StatusUnauthorized || !reflect.DeepEqual(out, want) {
			t.Errorf("%s: %d %v, want 401 %v", name, resp.StatusCode, out, want)
		}
	}
	update := func(fn func(*store.Game)) {
		t.Helper()
		g, err := st.GetGame(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		fn(&g)
		if err := st.SaveGame(ctx, g, "", clk.Now()); err != nil {
			t.Fatal(err)
		}
	}

	expectRejected("wrong secret", `{"game_id":"`+id+`","game_secret":"wrong"}`)
	expectRejected("unknown ID", `{"game_id":"nope","game_secret":"`+secret+`"}`)
	expectRejected("empty body", `{}`)
	if resp, out := post(t, srv.URL+"/games/verify", `{`); resp.StatusCode != http.StatusBadRequest || errCode(out) != "bad_request" {
		t.Errorf("malformed: %d %v", resp.StatusCode, out)
	}

	// A check changes nothing: it isn't activity and doesn't take the seat.
	gameBefore, err := st.GetGame(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	hostBefore, err := st.GetPlayer(ctx, hostID)
	if err != nil {
		t.Fatal(err)
	}
	clk.Advance(time.Hour)
	expectOK("WAITING_FOR_GUEST_TO_JOIN", host["display_name"])
	if g, err := st.GetGame(ctx, id); err != nil || g != gameBefore || g.GuestPlayerID != "" {
		t.Fatalf("game changed: %+v, want %+v (err %v)", g, gameBefore, err)
	}
	if p, err := st.GetPlayer(ctx, hostID); err != nil || p != hostBefore {
		t.Fatalf("host changed: %+v, want %+v (err %v)", p, hostBefore, err)
	}

	update(func(g *store.Game) {
		g.GuestPlayerID = guestID
		if g.State, err = rules.Join(g.State); err != nil {
			t.Fatal(err)
		}
	})
	expectOK("ACTIVE", host["display_name"])

	update(func(g *store.Game) {
		if g.State, err = rules.Close(g.State); err != nil {
			t.Fatal(err)
		}
	})
	expectOK("CLOSED", host["display_name"])

	if err := st.DeletePlayer(ctx, hostID); err != nil {
		t.Fatal(err)
	}
	expectOK("CLOSED", nil)

	if err := st.DeleteGame(ctx, id); err != nil {
		t.Fatal(err)
	}
	expectRejected("deleted game", valid)
}

func TestHealthz(t *testing.T) {
	srv, st := newServer(t)
	resp, err := http.Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || strings.TrimSpace(string(b)) != `{"status":"ok"}` {
		t.Fatalf("%d %s", resp.StatusCode, b)
	}

	st.Close()
	resp, err = http.Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable || errCode(out) == "" {
		t.Fatalf("closed db: %d %v", resp.StatusCode, out)
	}
}

func TestMethodNotAllowed(t *testing.T) {
	srv, _ := newServer(t)
	for _, path := range []string{"/players", "/players/verify", "/games/verify"} {
		resp, err := http.Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusMethodNotAllowed {
			t.Fatalf("%s: status %d", path, resp.StatusCode)
		}
	}
}

func preflight(t *testing.T, url, origin string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodOptions, url, nil)
	req.Header.Set("Origin", origin)
	req.Header.Set("Access-Control-Request-Method", "POST")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp
}

func TestCORS(t *testing.T) {
	srv, _ := newServer(t, "http://localhost:5173")

	resp := preflight(t, srv.URL+"/players", "http://localhost:5173")
	if resp.StatusCode != http.StatusNoContent ||
		resp.Header.Get("Access-Control-Allow-Origin") != "http://localhost:5173" ||
		resp.Header.Get("Access-Control-Allow-Methods") != "GET, POST, OPTIONS" ||
		resp.Header.Get("Access-Control-Allow-Headers") != "Content-Type" ||
		resp.Header.Get("Vary") != "Origin" {
		t.Fatalf("allowed preflight: %d %v", resp.StatusCode, resp.Header)
	}

	for _, path := range []string{"/players/verify", "/games/verify"} {
		resp = preflight(t, srv.URL+path, "http://localhost:5173")
		if resp.StatusCode != http.StatusNoContent || resp.Header.Get("Access-Control-Allow-Origin") != "http://localhost:5173" {
			t.Fatalf("%s preflight: %d %v", path, resp.StatusCode, resp.Header)
		}
	}

	resp = preflight(t, srv.URL+"/games", "http://evil.example")
	if resp.Header.Get("Access-Control-Allow-Origin") != "" || resp.Header.Get("Access-Control-Allow-Methods") != "" {
		t.Fatalf("denied preflight got CORS headers: %v", resp.Header)
	}

	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/healthz", nil)
	req.Header.Set("Origin", "http://localhost:5173")
	r2, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	r2.Body.Close()
	if r2.Header.Get("Access-Control-Allow-Origin") != "http://localhost:5173" {
		t.Fatalf("simple request missing ACAO: %v", r2.Header)
	}
}

func TestCORSWildcard(t *testing.T) {
	srv, _ := newServer(t, "*")
	resp := preflight(t, srv.URL+"/players", "http://anything.example")
	if resp.Header.Get("Access-Control-Allow-Origin") != "http://anything.example" {
		t.Fatalf("wildcard: %v", resp.Header)
	}
}

func TestCORSEmptyIsSameOriginOnly(t *testing.T) {
	srv, _ := newServer(t)
	resp := preflight(t, srv.URL+"/players", "http://localhost:5173")
	if resp.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("empty list allowed cross origin: %v", resp.Header)
	}
}
