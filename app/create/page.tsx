'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAppStore } from '@/lib/store';
import type { Subtitle, VideoClip } from '@/src/types';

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

export default function CreateReelPage() {
  const router = useRouter();
  const setClips = useAppStore((state) => state.setClips);
  const setGeneratedSubtitles = useAppStore((state) => state.setGeneratedSubtitles);
  const setProductData = useAppStore((state) => state.setProductData);
  const setVideoAspectRatio = useAppStore((state) => state.setVideoAspectRatio);
  const setVideoResolution = useAppStore((state) => state.setVideoResolution);
  const [topic, setTopic] = useState('');
  const [tone, setTone] = useState('energetic and engaging');
  const [platform, setPlatform] = useState('Instagram Reels');
  const [duration, setDuration] = useState('15');
  const [plan, setPlan] = useState<ReelPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [generationNotice, setGenerationNotice] = useState('');

  async function generate() {
    if (topic.trim().length < 3) {
      setError('Enter a little more detail about your Reel topic.');
      return;
    }

    setLoading(true);
    setError('');
    setPlan(null);
    setGenerationNotice('');

    try {
      const response = await fetch('/api/ai/reel-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: topic.trim(), tone, platform, duration: Number(duration) }),
      });
      const data = await response.json() as { plan?: ReelPlan; error?: string; generationMode?: 'ai' | 'template'; notice?: string };
      if (!response.ok || !data.plan) {
        throw new Error(data.error || 'Could not generate the storyboard.');
      }
      setPlan(data.plan);
      setGenerationNotice(data.notice || (data.generationMode === 'template' ? 'Starter template — AI was unavailable.' : ''));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  async function copyText(value: string) {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      setError('Copy was blocked by your browser. You can select the text and copy it manually.');
    }
  }

  function openInEditor() {
    if (!plan || plan.scenes.length === 0) return;

    let elapsed = 0;
    const clips: VideoClip[] = plan.scenes.map((scene, index) => {
      const duration = Math.max(1, Number(scene.durationSeconds) || 3);
      const clip: VideoClip = {
        plotName: `Scene ${scene.scene || index + 1}`,
        text: scene.narration || scene.visualDirection || '',
        imageUrl: null,
        audioUrl: '',
        duration,
        index,
        totalClips: plan.scenes.length,
        imageEffect: 'zoom',
        transitionType: index === 0 ? 'none' : 'fade',
        transitionDuration: 0.4,
      };
      elapsed += duration;
      return clip;
    });

    let startTime = 0;
    const subtitles: Subtitle[] = plan.scenes
      .filter((scene) => scene.onScreenText?.trim())
      .map((scene, index) => {
        const start = startTime;
        const end = start + Math.max(1, Number(scene.durationSeconds) || 3);
        startTime = end;
        return {
          id: `ai-scene-${index + 1}`,
          text: scene.onScreenText.trim(),
          startTime: start,
          endTime: end,
          position: 'bottom',
          fontSize: 5,
          color: '#ffffff',
          backgroundColor: 'rgba(5, 12, 28, 0.72)',
          align: 'center',
          fontWeight: 800,
          textShadow: '0 2px 8px rgba(0,0,0,0.8)',
        };
      });

    setClips(clips);
    setGeneratedSubtitles(subtitles);
    setProductData({
      name: plan.title || topic.trim(),
      description: plan.caption || '',
      images: [],
      reviews: [],
    });
    setVideoAspectRatio('9:16');
    setVideoResolution('720p');
    router.push('/video-edit');
  }

  const fullStoryboard = plan
    ? [
        plan.title,
        `HOOK: ${plan.hook}`,
        ...plan.scenes.map((scene) =>
          `SCENE ${scene.scene} (${scene.durationSeconds}s)\nVISUAL: ${scene.visualDirection}\nON-SCREEN TEXT: ${scene.onScreenText}\nNARRATION: ${scene.narration}`,
        ),
        `CAPTION: ${plan.caption}`,
        plan.hashtags.join(' '),
      ].join('\n\n')
    : '';

  return (
    <main className="min-h-screen bg-[#080d1b] px-4 py-8 text-white sm:px-6">
      <div className="mx-auto max-w-3xl">
        <Link href="/" className="text-sm text-cyan-300 hover:text-cyan-200">← Frank Labs Reel Studio</Link>

        <header className="mb-8 mt-8">
          <p className="mb-2 text-xs font-semibold uppercase tracking-[0.24em] text-cyan-300">Frank Labs AI Studio</p>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Create your next Reel</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-300">
            Give the AI a topic. Get a ready-to-edit storyboard with a hook, scene directions,
            on-screen text, narration and a social caption.
          </p>
        </header>

        <section className="rounded-2xl border border-blue-400/20 bg-[#101a30] p-5 shadow-xl shadow-blue-950/30 sm:p-6">
          <label htmlFor="topic" className="mb-2 block text-sm font-semibold text-slate-100">What should the Reel be about?</label>
          <textarea
            id="topic"
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
            maxLength={500}
            rows={4}
            placeholder="Example: 3 practical ways university students can use AI to save time..."
            className="w-full resize-y rounded-xl border border-slate-700 bg-[#080f20] p-3 text-sm text-white outline-none transition focus:border-cyan-400"
          />
          <div className="mt-1 text-right text-xs text-slate-500">{topic.length}/500</div>

          <div className="mt-5 grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="platform" className="mb-2 block text-sm font-medium text-slate-200">Platform</label>
              <select id="platform" value={platform} onChange={(event) => setPlatform(event.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#080f20] p-3 text-sm text-white">
                <option>Instagram Reels</option>
                <option>TikTok</option>
                <option>YouTube Shorts</option>
              </select>
            </div>
            <div>
              <label htmlFor="duration" className="mb-2 block text-sm font-medium text-slate-200">Length</label>
              <select id="duration" value={duration} onChange={(event) => setDuration(event.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#080f20] p-3 text-sm text-white">
                <option value="15">15 seconds</option>
                <option value="20">20 seconds</option>
                <option value="30">30 seconds</option>
              </select>
            </div>
            <div>
              <label htmlFor="tone" className="mb-2 block text-sm font-medium text-slate-200">Style</label>
              <select id="tone" value={tone} onChange={(event) => setTone(event.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#080f20] p-3 text-sm text-white">
                <option value="energetic and engaging">Energetic</option>
                <option value="professional and clear">Professional</option>
                <option value="friendly and conversational">Friendly</option>
                <option value="educational and practical">Educational</option>
                <option value="funny and playful">Funny</option>
                <option value="cinematic and inspiring">Cinematic</option>
              </select>
            </div>
          </div>

          {error && <p role="alert" className="mt-4 rounded-lg border border-red-400/30 bg-red-950/40 p-3 text-sm text-red-200">{error}</p>}

          <button type="button" onClick={generate} disabled={loading || topic.trim().length < 3}
            className="mt-6 flex w-full items-center justify-center rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-5 py-3.5 text-sm font-bold text-white shadow-lg shadow-blue-900/30 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50">
            {loading ? 'Creating your storyboard…' : '✦ Generate Reel storyboard'}
          </button>
          <p className="mt-3 text-center text-xs text-slate-500">AI creates the plan first. You review it before making or exporting the video.</p>
        </section>

        {plan && (
          <section className="mt-8 space-y-5">
            {generationNotice && <p role="status" className="rounded-xl border border-amber-400/30 bg-amber-950/30 p-4 text-sm leading-6 text-amber-100">{generationNotice}</p>}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-cyan-300">Your storyboard</p>
                <h2 className="mt-1 text-2xl font-bold">{plan.title}</h2>
              </div>
              <div className="flex flex-wrap gap-2">
                <button onClick={() => void copyText(fullStoryboard)} className="rounded-lg border border-cyan-400/40 px-4 py-2 text-sm font-semibold text-cyan-200 hover:bg-cyan-400/10">
                  Copy full plan
                </button>
                <button onClick={openInEditor} className="rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2 text-sm font-bold text-white hover:brightness-110">
                  Open in video editor →
                </button>
              </div>
            </div>
            <p className="text-xs leading-5 text-amber-200/90">This creates an editable vertical timeline with scene text and timing. Visual footage and voice narration are not generated yet.</p>

            <div className="rounded-xl border border-cyan-400/20 bg-cyan-950/30 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-cyan-300">Opening hook</p>
              <p className="mt-2 text-lg font-semibold">{plan.hook}</p>
            </div>

            <div className="space-y-3">
              {plan.scenes.map((scene) => (
                <article key={scene.scene} className="rounded-xl border border-slate-700 bg-[#101a30] p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="font-semibold">Scene {scene.scene}</h3>
                    <span className="rounded-full bg-blue-400/10 px-3 py-1 text-xs text-cyan-200">{scene.durationSeconds}s</span>
                  </div>
                  <p className="text-sm leading-6 text-slate-300"><strong className="text-slate-100">Visual:</strong> {scene.visualDirection}</p>
                  <p className="mt-2 text-sm leading-6 text-cyan-200"><strong>Text overlay:</strong> {scene.onScreenText}</p>
                  <p className="mt-2 text-sm leading-6 text-slate-300"><strong className="text-slate-100">Narration:</strong> {scene.narration}</p>
                </article>
              ))}
            </div>

            <div className="rounded-xl border border-slate-700 bg-[#101a30] p-4">
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-semibold">Post caption</h3>
                <button onClick={() => void copyText(`${plan.caption}\n\n${plan.hashtags.join(' ')}`)} className="text-sm text-cyan-300 hover:text-cyan-100">Copy caption</button>
              </div>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-300">{plan.caption}</p>
              <p className="mt-3 text-sm text-cyan-200">{plan.hashtags.join(' ')}</p>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
