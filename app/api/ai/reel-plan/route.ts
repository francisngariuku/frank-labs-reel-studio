import { NextRequest, NextResponse } from 'next/server';
import { createRateLimiter, getClientIp } from '@/app/api/render/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;

const aiRateLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 5 });

type Scene = {
  scene: number;
  durationSeconds: number;
  visualDirection: string;
  onScreenText: string;
  narration: string;
};

type ReelPlan = {
  title: string;
  hook: string;
  caption: string;
  hashtags: string[];
  scenes: Scene[];
};

function parsePlan(text: string): ReelPlan | null {
  const cleaned = text.trim().replace(/^`{3}(?:json)?\s*/i, '').replace(/\s*`{3}$/, '');
  try {
    const value: unknown = JSON.parse(cleaned);
    if (!value || typeof value !== 'object') return null;
    const plan = value as Record<string, unknown>;
    if (
      typeof plan.title !== 'string' ||
      typeof plan.hook !== 'string' ||
      typeof plan.caption !== 'string' ||
      !Array.isArray(plan.hashtags) ||
      !Array.isArray(plan.scenes)
    ) return null;

    const scenes = plan.scenes
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map((item, index) => ({
        scene: index + 1,
        durationSeconds: Number(item.durationSeconds),
        visualDirection: String(item.visualDirection ?? ''),
        onScreenText: String(item.onScreenText ?? ''),
        narration: String(item.narration ?? ''),
      }));

    if (scenes.length < 4 || scenes.length > 6) return null;
    if (scenes.some((scene) =>
      !Number.isFinite(scene.durationSeconds) ||
      scene.durationSeconds < 1 ||
      scene.durationSeconds > 8 ||
      !scene.visualDirection ||
      !scene.onScreenText ||
      !scene.narration
    )) return null;

    return {
      title: plan.title.slice(0, 100),
      hook: plan.hook.slice(0, 180),
      caption: plan.caption.slice(0, 1000),
      hashtags: plan.hashtags
        .filter((tag): tag is string => typeof tag === 'string')
        .slice(0, 12)
        .map((tag) => tag.startsWith('#') ? tag : `#${tag}`),
      scenes,
    };
  } catch {
    return null;
  }
}

function makeFallbackPlan(topic: string, duration: number): ReelPlan {
  const cleanTopic = topic.replace(/[<>]/g, '').trim();
  const parts = [
    { visualDirection: 'Start with a bold close-up or a quick visual that makes viewers stop scrolling.', onScreenText: 'Wait — here is the key idea', narration: `Here is something worth knowing about ${cleanTopic}.` },
    { visualDirection: 'Show the main problem, using a simple example or relevant footage.', onScreenText: 'The problem', narration: `First, understand the challenge and why it matters to your audience.` },
    { visualDirection: 'Show a practical tip, demonstration, or useful detail related to the topic.', onScreenText: 'A practical solution', narration: `The useful step is to focus on one practical action you can take today.` },
    { visualDirection: 'Show the positive outcome or a before-and-after style visual.', onScreenText: 'Make it work for you', narration: `Put that idea into action, keep it simple, and learn from the results.` },
    { visualDirection: 'End with a clean branded frame and a clear call to action.', onScreenText: 'Follow for more', narration: `Save this Reel and follow for more practical ideas about ${cleanTopic}.` },
  ];
  const base = Math.floor(duration / parts.length);
  let remainder = duration - base * parts.length;
  const scenes = parts.map((part, index) => ({
    scene: index + 1,
    durationSeconds: base + (remainder-- > 0 ? 1 : 0),
    ...part,
  }));
  return {
    title: cleanTopic.length > 80 ? `${cleanTopic.slice(0, 77)}...` : cleanTopic,
    hook: `Want a clearer way to understand ${cleanTopic}? Start here.`,
    caption: `${cleanTopic}\n\nHere are a few practical ideas to get started. Which one will you try first? Share your thoughts in the comments and save this for later.`,
    hashtags: ['#FrankLabs', '#LearnSomething', '#PracticalTips', '#DigitalGrowth'],
    scenes,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function requestGemini(apiKey: string, model: string, prompt: string): Promise<Response> {
  return fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      model,
      input: prompt,
      store: false,
      generation_config: { max_output_tokens: 1600, thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            hook: { type: 'string' },
            caption: { type: 'string' },
            hashtags: { type: 'array', items: { type: 'string' } },
            scenes: {
              type: 'array', minItems: 4, maxItems: 6,
              items: {
                type: 'object',
                properties: {
                  durationSeconds: { type: 'number' },
                  visualDirection: { type: 'string' },
                  onScreenText: { type: 'string' },
                  narration: { type: 'string' },
                },
                required: ['durationSeconds', 'visualDirection', 'onScreenText', 'narration'],
              },
            },
          },
          required: ['title', 'hook', 'caption', 'hashtags', 'scenes'],
        },
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });
}

export async function POST(request: NextRequest) {
  const rate = aiRateLimiter.check(getClientIp(request));
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'You have reached the current AI generation limit. Please try again later.' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Please send valid JSON.' }, { status: 400 });
  }
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'A Reel topic is required.' }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  const topic = typeof input.topic === 'string' ? input.topic.trim() : '';
  const platform = typeof input.platform === 'string' ? input.platform : 'Instagram Reels';
  const tone = typeof input.tone === 'string' ? input.tone : 'engaging';
  const duration = Number(input.duration ?? 15);

  if (topic.length < 3 || topic.length > 500) {
    return NextResponse.json({ error: 'Topic must be between 3 and 500 characters.' }, { status: 400 });
  }
  if (!Number.isFinite(duration) || duration < 12 || duration > 30) {
    return NextResponse.json({ error: 'Choose a duration between 12 and 30 seconds.' }, { status: 400 });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { plan: makeFallbackPlan(topic, duration), generationMode: 'template', notice: 'AI is not connected right now, so this editable starter plan was created without AI.' },
    );
  }

  const prompt = `Create a concise, high-retention short-form video storyboard.
Topic: ${topic}
Platform: ${platform}
Tone: ${tone}
Target total duration: ${duration} seconds.
Audience: general social-media viewers.
Create 4 to 6 scenes whose durations add up to approximately ${duration} seconds.
Make the first 2 seconds a strong hook. Use clear, natural language and avoid unsupported factual claims.
For every scene provide a practical visual direction, short on-screen text, and spoken narration.
Return ONLY valid JSON with title, hook, caption, hashtags (array), and scenes (array of objects with durationSeconds, visualDirection, onScreenText, narration). No markdown fences.`;

  // Two models, at most three calls total. Retry only transient failures, with
  // exponential backoff and jitter to avoid hammering an overloaded endpoint.
  const attempts = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'];
  let lastStatus = 503;
  for (let index = 0; index < attempts.length; index++) {
    if (index > 0) await sleep(800 * (2 ** (index - 1)) + Math.floor(Math.random() * 350));
    const model = attempts[index];
    try {
      const response = await requestGemini(apiKey, model, prompt);
      if (response.ok) {
        const result = await response.json() as {
          steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
        };
        const outputText = result.steps
          ?.filter((step) => step.type === 'model_output')
          .flatMap((step) => step.content ?? [])
          .filter((part) => part.type === 'text')
          .map((part) => part.text ?? '')
          .join('\n') ?? '';
        const plan = parsePlan(outputText);
        if (plan) return NextResponse.json({ plan, generationMode: 'ai' });
        console.error(`Gemini returned an invalid Reel plan from ${model}`);
        lastStatus = 502;
        continue;
      }

      lastStatus = response.status;
      const errorBody = await response.clone().json().catch(() => null) as { error?: { message?: string } } | null;
      console.error(`Gemini request failed on ${model}:`, response.status, errorBody?.error?.message);
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      if (!retryable) break;
    } catch (error) {
      lastStatus = 502;
      console.error(`Gemini request error on ${model}:`, error);
    }
  }

  console.warn('Gemini unavailable after retries; returning an editable template storyboard.');
  return NextResponse.json({
    plan: makeFallbackPlan(topic, duration),
    generationMode: 'template',
    notice: 'Gemini is temporarily unavailable. We created an editable starter storyboard instead, so you can keep working.',
    upstreamStatus: lastStatus,
  });
}
