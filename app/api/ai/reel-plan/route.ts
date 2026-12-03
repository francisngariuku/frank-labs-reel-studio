import { NextRequest, NextResponse } from 'next/server';
import { createRateLimiter, getClientIp } from '@/app/api/render/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Conservative per-instance quota guard while the app is in its private MVP phase.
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
  const cleaned = text.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/i, '');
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

export async function POST(request: NextRequest) {
  const rate = aiRateLimiter.check(getClientIp(request));
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'You have reached the current AI generation limit. Please try again later.' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } },
    );
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: 'AI is not connected yet. Add GEMINI_API_KEY in the hosting environment.' },
      { status: 503 },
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

  const prompt = `Create a concise, high-retention short-form video storyboard.
Topic: ${topic}
Platform: ${platform}
Tone: ${tone}
Target total duration: ${duration} seconds.
Audience: general social-media viewers.
Create 4 to 6 scenes whose durations add up to approximately ${duration} seconds.
Make the first 2 seconds a strong hook. Use clear, natural language and avoid unsupported factual claims.
For every scene provide a practical visual direction that can be filmed or represented with a photo/stock-style image, short on-screen text (ideally under 8 words), and spoken narration.
Return ONLY valid JSON, with exactly this shape:
{
  "title": "short working title",
  "hook": "opening hook",
  "caption": "engaging post caption with a call to action",
  "hashtags": ["tag1", "tag2"],
  "scenes": [
    {
      "durationSeconds": 3,
      "visualDirection": "what should appear on screen",
      "onScreenText": "short text overlay",
      "narration": "spoken words for this scene"
    }
  ]
}
No markdown fences and no extra keys.`;

  try {
    const models = ['gemini-3.8-flash', 'gemini-3.5-flash-lite'];
    let response: Response | undefined;

    for (const model of models) {
      response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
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
                  type: 'array',
                  minItems: 4,
                  maxItems: 6,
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
        signal: AbortSignal.timeout(45_000),
      });

      if (response.ok) break;

      const retryable = response.status === 429 || response.status >= 500;
      const errorBody = await response.clone().json().catch(() => null) as
        | { error?: { message?: string } }
        | null;
      console.error(`Gemini interaction failed on ${model}:`, response.status, errorBody?.error?.message);

      if (!retryable || model === models[models.length - 1]) break;
    }

    if (!response?.ok) {
      const status = response?.status ?? 502;
      return NextResponse.json(
        { error: status === 429
          ? 'AI is receiving too many requests. Please wait a little and try again.'
          : 'The AI service is temporarily unavailable. Please try again shortly.' },
        { status: status === 429 ? 429 : 502 },
      );
    }

    if (!response.ok) {
      const errorBody = await response.json().catch(() => null) as
        | { error?: { message?: string } }
        | null;
      console.error('Gemini interaction failed:', response.status, errorBody?.error?.message);
      return NextResponse.json(
        { error: response.status === 429
          ? 'AI is receiving too many requests. Please wait a little and try again.'
          : 'The AI service could not create this Reel plan. Please try again.' },
        { status: response.status === 429 ? 429 : 502 },
      );
    }

    const result = await response.json() as {
      steps?: Array<{
        type?: string;
        content?: Array<{ type?: string; text?: string }>;
      }>;
    };
    const outputText = result.steps
      ?.filter((step) => step.type === 'model_output')
      .flatMap((step) => step.content ?? [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('\\n') ?? '';
    const plan = parsePlan(outputText);

    if (!plan) {
      return NextResponse.json(
        { error: 'The AI returned an incomplete plan. Please generate it once more.' },
        { status: 502 },
      );
    }

    return NextResponse.json({ plan });
  } catch (error) {
    console.error('Reel plan generation error:', error);
    return NextResponse.json(
      { error: 'Could not reach the AI service. Check the connection and try again.' },
      { status: 502 },
    );
  }
}
