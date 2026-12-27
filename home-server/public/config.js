// MoeTerm deployment config — the whole architecture in two lines.
// Game/projector: Cloudflare Pages at moeterm.stemunleashed.org
// Score server:   home desktop, named Cloudflare Tunnel, moeterm-api.stemunleashed.org
// For a local rehearsal, override per-page with ?api=http://127.0.0.1:8788
export const API_BASE = "https://moeterm-api.stemunleashed.org";
export const DEFAULT_ROOM = "moeterm";
