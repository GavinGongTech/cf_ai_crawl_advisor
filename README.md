# cf_ai_crawl_advisor

**Live demo:** https://cf-ai-crawl-advisor.gyg2009.workers.dev

An AI-powered content crawl policy advisor built on Cloudflare's developer platform. Helps website owners understand how AI crawlers interact with their content and generates a personalized **ALLOW / BLOCK / CHARGE** recommendation using Cloudflare's AI Crawl Control system.

## Cloudflare Technologies Used

This project uses four Cloudflare platform primitives, mapped directly to the assignment requirements:

### LLM — Workers AI
Model: `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (Llama 3.3 70B)

All three pipeline steps call Workers AI. No external API keys are required — inference runs on Cloudflare's GPU network. The LLM is invoked from `src/workflow.ts` (pipeline steps) and `src/index.ts` (follow-up turns).

### Workflow / Coordination — Cloudflare Workflows
Class: `CrawlAnalysisWorkflow` in `src/workflow.ts`

A `WorkflowEntrypoint` with three sequential steps: classify → analyze → recommend. Each step calls Workers AI independently. Workflows provide automatic retries and durable execution — if a step fails mid-pipeline, it can resume without starting over. The Worker polls `instance.status()` until the Workflow completes.

### User Input — Workers Assets (chat UI)
File: `public/index.html`

A single-page chat interface served directly from the Worker via Workers Assets (no separate Pages deployment needed). The UI sends messages to `/api/chat`, renders assistant replies with a typing indicator, and manages session state in `sessionStorage`. Zero external dependencies.

### Memory / State — Durable Objects
Class: `ConversationSession` in `src/session.ts`

Each browser session gets its own Durable Object instance, keyed by a UUID stored in `sessionStorage`. The DO persists the full conversation history (capped at 20 messages), the classified website profile, and a flag indicating whether the initial analysis pipeline has run. State survives Worker restarts and redeploys.

---

## What it does

1. You describe your website — content type, monetization model, and concerns.
2. A 3-step Cloudflare Workflow runs:
   - **Step 1 — Classify**: Identifies your content type, monetization model, and a sensitivity score (1–10)
   - **Step 2 — Analyze**: Scores the impact of three crawler categories on your site
   - **Step 3 — Recommend**: Generates a plain-English ALLOW / BLOCK / CHARGE policy
3. You can ask follow-up questions to refine the recommendation — full conversation history is preserved per session via Durable Objects.

## Project Structure

```
cf_ai_crawl_advisor/
├── src/
│   ├── index.ts          # Worker entry point and routing
│   ├── workflow.ts       # Cloudflare Workflow (3-step pipeline)
│   ├── session.ts        # Durable Object (conversation history)
│   └── prompts.ts        # All LLM system prompts as constants
├── public/
│   └── index.html        # Chat UI (single file, no dependencies)
├── wrangler.toml         # Cloudflare config
├── worker-configuration.d.ts  # Env type bindings
├── package.json
├── tsconfig.json
├── README.md
└── PROMPTS.md            # All AI prompts used (coding + runtime)
```

## Prerequisites

- Node.js 18+
- Wrangler CLI: `npm install -g wrangler`
- A Cloudflare account (free tier works — Workers AI and Workflows are available)

## Running Locally

```bash
git clone https://github.com/GavinGongTech/cf_ai_crawl_advisor
cd cf_ai_crawl_advisor
npm install
```

Log in to Cloudflare:
```bash
wrangler login
```

Start the local dev server:
```bash
npm run dev
```

Open [http://localhost:8787](http://localhost:8787) in your browser.

> **Note**: Workers AI calls are proxied to Cloudflare's network even in local dev — you need an internet connection and a logged-in Wrangler session. Durable Objects and Workflows run locally via Wrangler's simulator.

## Deploy to Cloudflare

```bash
npm run deploy
```

Wrangler will output a `*.workers.dev` URL. Open it in your browser.

## How to Use

1. Open the app in your browser
2. Describe your website — what content you publish, how you monetize, and any concerns
3. Read the policy recommendation — you'll get ALLOW / BLOCK / CHARGE for:
   - **Training crawlers** (GPTBot, CCBot, Common Crawl)
   - **Search/inference crawlers** (PerplexityBot, Googlebot-AI, Bingbot)
   - **Undeclared crawlers** (unknown affiliation)
4. Ask follow-up questions: *"What if I add a paywall next year?"*, *"I actually don't mind search crawlers"*
5. Use the recommendation as a starting point in your Cloudflare dashboard under **Security → Bots → AI Crawl Control**

## Example Conversation

**User:** I run an independent news site covering local NYC politics. I have about 200 paid subscribers and the rest of the site is ad-supported. I spend a lot of time on original reporting.

**Advisor:**
> Based on your profile as an original journalism publisher with a hybrid monetization model, here's your recommended policy:
>
> **Training crawlers (GPTBot, CCBot): BLOCK** — Your original reporting is exactly the kind of high-value content AI companies want for training datasets. Allowing free access undermines your subscriber value proposition.
>
> **Search/inference crawlers (PerplexityBot, Googlebot-AI): CHARGE** — These crawlers surface your content in AI-generated answers, directly replacing user visits. You deserve compensation for that traffic substitution.
>
> **Undeclared crawlers: BLOCK** — No declared purpose means no verifiable benefit to you.
>
> **Next step:** In your Cloudflare dashboard, navigate to Security → Bots → AI Crawl Control and set your default policy to Block, then create exceptions for verified search crawlers you want to charge.
>
> One question: do any of your paid subscriber benefits depend on being indexed by AI search tools?

## Architecture

```
User message
    ↓
[Step 1: classifyContent]   — Workers AI → content type, monetization, sensitivity score
    ↓
[Step 2: analyzeCrawlerImpact] — Workers AI → impact scores per crawler category
    ↓
[Step 3: generateRecommendation] — Workers AI → plain-English policy recommendation
    ↓
Response stored in Durable Object session
    ↓
Returned to chat UI

Follow-up turns skip the Workflow and call Workers AI directly with full history.
History is capped at 20 messages to stay within Durable Object storage limits.
```

## AI Prompts

All prompts used at runtime and during development are documented in [PROMPTS.md](./PROMPTS.md).

## Why This Project

Cloudflare's 2025 Impact Report highlights AI Crawl Control as a flagship initiative — giving website owners visibility into how AI companies use their content and tools to allow, block, or charge crawlers. This project builds a conversational interface on top of that mission: helping the millions of small publishers on Cloudflare's network understand and act on their crawl policy without needing to be security experts.
