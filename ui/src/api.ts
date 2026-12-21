export type AgentKind = "antigravity" | "claude_code" | "codex" | "custom_mcp";
export type SessionStatus = "active" | "idle";
export type SectionView = "original" | "refined";
export type SectionSource = "transcript" | "mcp_pushed";
export type RefineMode = "in_place" | "send_to_session";

export interface SessionSummary {
  id: string;
  agent: AgentKind;
  title: string;
  status: SessionStatus;
  modified_at: string;
  transcript_path?: string | null;
  interaction_count: number;
}

export interface HeadingAnchor {
  level: number;
  text: string;
  slug: string;
}

export interface TocEntry {
  interaction_index: number;
  turn_id: string;
  title: string;
  created_at: string;
  headings: HeadingAnchor[];
  has_refinement: boolean;
  is_streaming: boolean;
}

export interface Section {
  id: string;
  step_index?: number | null;
  title?: string | null;
  raw_markdown: string;
  refined_markdown?: string | null;
  active_view: SectionView;
  source: SectionSource;
  created_at: string;
}

export interface Interaction {
  index: number;
  turn_id: string;
  user_prompt: string;
  created_at: string;
  sections: Section[];
  progress_notes: Section[];
}

export interface SessionBootstrap {
  summary: SessionSummary;
  toc: TocEntry[];
  latest_interaction: Interaction | null;
  visible_start_index: number;
  pushed_docs: Section[];
}

export interface RdownConfig {
  refine_skill_path: string;
  refine_model: string;
  show_prompts_by_default: boolean;
  collapse_progress_notes: boolean;
  follow_active_session: boolean;
  port: number;
  window_mode: string;
  theme: "obsidian" | "pitch" | string;
  antigravity_data_dir: string;
  tts_voice: string;
  tts_speed: number;
  tts_skip_code_blocks: boolean;
  tts_model_dir: string;
  reader_max_width_px: number | null;
}

export interface TtsVoice {
  id: string;
  name: string;
  gender: string;
  description: string;
}

export type TtsEngineState =
  | "not_installed"
  | "idle"
  | "loading"
  | "ready"
  | "error";

export interface TtsStatusResponse {
  engine: string;
  state: TtsEngineState;
  message?: string | null;
  sample_rate: number;
  active_voice: string;
  model_dir: string;
  assets_installed: boolean;
  voices: TtsVoice[];
}

export type SkillPathStatus =
  | { status: "built_in_default" }
  | { status: "found"; resolved_path: string; display_name: string }
  | { status: "not_found"; configured_path: string };

export interface ConfigResponse {
  config: RdownConfig;
  config_path: string;
  skill_path_status: SkillPathStatus;
}

export type WsEvent =
  | { type: "session_switched"; session_id: string }
  | { type: "sessions_updated"; latest_session_id?: string | null }
  | { type: "follow_state_changed"; paused: boolean }
  | { type: "toc_updated"; session_id: string; toc: TocEntry[] }
  | { type: "interaction_updated"; session_id: string; interaction: Interaction }
  | { type: "pushed_doc"; session_id: string; section: Section }
  | {
      type: "refine_started";
      job_id: string;
      session_id: string;
      section_id: string;
      mode: RefineMode;
    }
  | {
      type: "refine_delta";
      job_id: string;
      session_id: string;
      section_id: string;
      chunk: string;
    }
  | {
      type: "refine_done";
      job_id: string;
      session_id: string;
      section_id: string;
      markdown: string;
    }
  | {
      type: "refine_error";
      job_id: string;
      session_id: string;
      section_id: string;
      message: string;
      suggested_prompt?: string | null;
    };

const TOKEN_STORAGE_KEY = "rdown_bearer_token";

/**
 * Extracts the bearer token from `#token=...`, stores it in sessionStorage,
 * and immediately strips the fragment from the URL bar via history.replaceState.
 */
export function resolveAuthToken(): string {
  const hash = window.location.hash;
  if (hash && hash.includes("token=")) {
    const params = new URLSearchParams(hash.slice(1));
    const fromHash = params.get("token");
    if (fromHash && fromHash.trim().length > 0) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, fromHash.trim());
      params.delete("token");
      const remaining = params.toString();
      const nextUrl =
        window.location.pathname +
        window.location.search +
        (remaining ? `#${remaining}` : "");
      window.history.replaceState(null, "", nextUrl);
      return fromHash.trim();
    }
  }
  return sessionStorage.getItem(TOKEN_STORAGE_KEY) || "";
}

export class ApiClient {
  private token: string;

  constructor(token: string) {
    this.token = token;
  }

  public getToken(): string {
    return this.token;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers || {});
    if (this.token) {
      headers.set("Authorization", `Bearer ${this.token}`);
    }
    if (init?.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const resp = await fetch(path, { ...init, headers });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(`HTTP ${resp.status}: ${text || resp.statusText}`);
    }
    return (await resp.json()) as T;
  }

  public listSessions(): Promise<SessionSummary[]> {
    return this.request<SessionSummary[]>("/api/sessions");
  }

  public getBootstrap(sessionId: string, manual = false): Promise<SessionBootstrap> {
    const qs = manual ? "?manual=true" : "";
    return this.request<SessionBootstrap>(
      `/api/sessions/${encodeURIComponent(sessionId)}/bootstrap${qs}`
    );
  }

  public setFollowPaused(
    paused: boolean
  ): Promise<{ ok: boolean; follow_paused: boolean }> {
    return this.request("/api/control/follow", {
      method: "POST",
      body: JSON.stringify({ paused }),
    });
  }

  public getInteractions(
    sessionId: string,
    start: number,
    end: number
  ): Promise<Interaction[]> {
    return this.request<Interaction[]>(
      `/api/sessions/${encodeURIComponent(sessionId)}/interactions?start=${start}&end=${end}`
    );
  }

  public setSectionView(
    sessionId: string,
    sectionId: string,
    view: SectionView
  ): Promise<{ ok: boolean; active_view: SectionView }> {
    return this.request(
      `/api/sessions/${encodeURIComponent(sessionId)}/sections/${encodeURIComponent(sectionId)}/view`,
      {
        method: "POST",
        body: JSON.stringify({ view }),
      }
    );
  }

  public startRefine(
    sessionId: string,
    payload: {
      section_id: string;
      mode: RefineMode;
      custom_prompt?: string;
      raw_markdown?: string;
      section_title?: string | null;
    }
  ): Promise<{ job_id: string }> {
    return this.request(
      `/api/sessions/${encodeURIComponent(sessionId)}/refine`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    );
  }

  public cancelRefine(jobId: string): Promise<{ cancelled: boolean }> {
    return this.request(`/api/refine/${encodeURIComponent(jobId)}`, {
      method: "DELETE",
    });
  }

  public getConfig(): Promise<ConfigResponse> {
    return this.request<ConfigResponse>("/api/config");
  }

  public saveConfig(config: RdownConfig): Promise<ConfigResponse> {
    return this.request<ConfigResponse>("/api/config", {
      method: "PUT",
      body: JSON.stringify(config),
    });
  }

  public getTtsStatus(): Promise<TtsStatusResponse> {
    return this.request<TtsStatusResponse>("/api/tts/status");
  }

  public async streamTts(
    payload: {
      text: string;
      voice?: string;
      normalize_markdown?: boolean;
      skip_code_blocks?: boolean;
    },
    signal?: AbortSignal
  ): Promise<Response> {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (this.token) {
      headers.set("Authorization", `Bearer ${this.token}`);
    }
    const resp = await fetch("/api/tts/stream", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(text || `TTS HTTP ${resp.status}`);
    }
    return resp;
  }

  public connectWs(
    onEvent: (event: WsEvent) => void,
    onStatus: (connected: boolean) => void
  ): () => void {
    let ws: WebSocket | null = null;
    let closed = false;
    let retryMs = 500;
    let timer: number | undefined;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(this.token)}`;
      ws = new WebSocket(url);

      ws.addEventListener("open", () => {
        retryMs = 500;
        onStatus(true);
      });

      ws.addEventListener("message", (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as WsEvent;
          onEvent(parsed);
        } catch {
          // ignore malformed event
        }
      });

      ws.addEventListener("close", () => {
        onStatus(false);
        if (!closed) {
          timer = window.setTimeout(connect, retryMs);
          retryMs = Math.min(retryMs * 1.8, 5000);
        }
      });

      ws.addEventListener("error", () => {
        ws?.close();
      });
    };

    connect();
    return () => {
      closed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      ws?.close();
    };
  }
}
