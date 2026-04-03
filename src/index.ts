import { FOLLOWUP_SYSTEM_PROMPT } from "./prompts";

export { ConversationSession } from "./session";
export { CrawlAnalysisWorkflow } from "./workflow";

// Helper: get or create a session DO stub by session ID
function getSession(env: Env, sessionId: string) {
  const id = env.CONVERSATION_SESSION.idFromName(sessionId);
  return env.CONVERSATION_SESSION.get(id);
}

// Helper: forward a request to the DO
async function doFetch(stub: DurableObjectStub, pathname: string, body?: unknown) {
  const url = `http://do${pathname}`;
  const init: RequestInit = body !== undefined
    ? { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
    : { method: "GET" };
  return stub.fetch(url, init);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // CORS headers for local dev
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Session-Id",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    // Serve the chat UI from Workers (no Pages needed for local dev)
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return (env as unknown as { ASSETS: { fetch: (r: Request) => Promise<Response> } }).ASSETS.fetch(request);
    }

    // POST /api/chat — main chat endpoint
    if (url.pathname === "/api/chat" && request.method === "POST") {
      try {
        const { message, sessionId } = await request.json<{ message: string; sessionId: string }>();

        if (!message || !sessionId) {
          return Response.json({ error: "message and sessionId are required" }, { status: 400, headers: corsHeaders });
        }

        const session = getSession(env, sessionId);

        // Fetch current session state
        const stateRes = await doFetch(session, "/state");
        const state = await stateRes.json<{
          messages: Array<{ role: "user" | "assistant"; content: string }>;
          profile: unknown | null;
          analysisComplete: boolean;
        }>();

        // Save user message to session
        await doFetch(session, "/addMessage", { role: "user", content: message });

        let assistantMessage: string;

        if (!state.analysisComplete) {
          // First turn (or pipeline not yet run): run the Workflow
          const instance = await env.CRAWL_ANALYSIS_WORKFLOW.create({
            params: {
              userMessage: message,
              conversationHistory: state.messages,
            },
          });

          // Wait for workflow result (polling with timeout)
          type WorkflowResult = { recommendation: string; profile: unknown };
          type StatusResult = { status: string; output?: WorkflowResult };
          let workflowOutput: WorkflowResult | undefined;
          const maxWait = 30_000;
          const pollInterval = 500;
          const start = Date.now();

          while (Date.now() - start < maxWait) {
            const status = await instance.status() as unknown as StatusResult;
            if (status.status === "complete") {
              workflowOutput = status.output;
              break;
            }
            if (status.status === "errored") {
              throw new Error("Workflow errored: " + JSON.stringify(status));
            }
            await new Promise((r) => setTimeout(r, pollInterval));
          }

          if (!workflowOutput) {
            throw new Error("Workflow timed out or returned no output");
          }

          const { recommendation, profile } = workflowOutput;

          // Persist profile and mark analysis complete
          await doFetch(session, "/setProfile", profile);
          await doFetch(session, "/setAnalysisComplete", { complete: true });

          assistantMessage = recommendation;
        } else {
          // Follow-up turns: skip workflow, use LLM directly with full history
          const historyMessages = state.messages.map((m) => ({
            role: m.role as "user" | "assistant",
            content: m.content,
          }));

          const response = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
            messages: [
              { role: "system", content: FOLLOWUP_SYSTEM_PROMPT },
              ...historyMessages,
              { role: "user", content: message },
            ],
            max_tokens: 400,
          });

          const r = response as { response?: string } | string;
          assistantMessage = typeof r === "string" ? r : (r.response ?? JSON.stringify(r));
        }

        // Save assistant reply to session
        await doFetch(session, "/addMessage", { role: "assistant", content: assistantMessage });

        return Response.json({ message: assistantMessage }, { headers: corsHeaders });
      } catch (err) {
        console.error(err);
        return Response.json(
          { error: "Something went wrong. Please try again." },
          { status: 500, headers: corsHeaders }
        );
      }
    }

    // POST /api/reset — clear a session
    if (url.pathname === "/api/reset" && request.method === "POST") {
      const { sessionId } = await request.json<{ sessionId: string }>();
      if (sessionId) {
        const session = getSession(env, sessionId);
        await doFetch(session, "/clear");
      }
      return Response.json({ ok: true }, { headers: corsHeaders });
    }

    return new Response("Not found", { status: 404 });
  },
};
