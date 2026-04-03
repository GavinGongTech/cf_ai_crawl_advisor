import { DurableObject } from "cloudflare:workers";

export interface Message {
  role: "user" | "assistant";
  content: string;
  timestamp: number;
}

export interface SessionState {
  messages: Message[];
  profile: {
    contentType?: string;
    monetization?: string;
    sensitivityScore?: number;
    summary?: string;
  } | null;
  analysisComplete: boolean;
}

const MAX_MESSAGES = 20;

export class ConversationSession extends DurableObject {
  private state: SessionState = {
    messages: [],
    profile: null,
    analysisComplete: false,
  };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Restore persisted state on startup
    this.ctx.blockConcurrencyWhile(async () => {
      const stored = await this.ctx.storage.get<SessionState>("state");
      if (stored) {
        this.state = stored;
      }
    });
  }

  private async persist() {
    await this.ctx.storage.put("state", this.state);
  }

  async addMessage(role: "user" | "assistant", content: string): Promise<void> {
    this.state.messages.push({ role, content, timestamp: Date.now() });
    // Cap history to avoid storage bloat
    if (this.state.messages.length > MAX_MESSAGES) {
      this.state.messages = this.state.messages.slice(-MAX_MESSAGES);
    }
    await this.persist();
  }

  async setProfile(profile: SessionState["profile"]): Promise<void> {
    this.state.profile = profile;
    await this.persist();
  }

  async setAnalysisComplete(complete: boolean): Promise<void> {
    this.state.analysisComplete = complete;
    await this.persist();
  }

  async getState(): Promise<SessionState> {
    return this.state;
  }

  async getMessages(): Promise<Message[]> {
    return this.state.messages;
  }

  async clearSession(): Promise<void> {
    this.state = { messages: [], profile: null, analysisComplete: false };
    await this.ctx.storage.delete("state");
  }

  // Fetch handler required by Durable Object RPC pattern used in this Worker
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/addMessage") {
      const { role, content } = await request.json<{ role: "user" | "assistant"; content: string }>();
      await this.addMessage(role, content);
      return new Response("ok");
    }

    if (request.method === "POST" && url.pathname === "/setProfile") {
      const profile = await request.json<SessionState["profile"]>();
      await this.setProfile(profile);
      return new Response("ok");
    }

    if (request.method === "POST" && url.pathname === "/setAnalysisComplete") {
      const { complete } = await request.json<{ complete: boolean }>();
      await this.setAnalysisComplete(complete);
      return new Response("ok");
    }

    if (request.method === "GET" && url.pathname === "/state") {
      return Response.json(this.state);
    }

    if (request.method === "POST" && url.pathname === "/clear") {
      await this.clearSession();
      return new Response("ok");
    }

    return new Response("Not found", { status: 404 });
  }
}
