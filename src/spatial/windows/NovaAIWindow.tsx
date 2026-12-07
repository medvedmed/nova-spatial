import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Sparkles,
  Mic,
  MicOff,
  Send,
  Globe,
  Volume2,
  VolumeX,
  X,
  Compass,
  Anchor,
  Maximize2,
  Film,
  Search,
} from 'lucide-react';
import type { SpatialAICommand } from '../xr/types';

interface NovaAIWindowProps {
  onCommand: (cmd: SpatialAICommand) => void;
}

interface AIMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  actionUrl?: string;
  actionLabel?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

async function fetchWikipediaAnswer(
  query: string
): Promise<{ title: string; extract: string; url: string } | null> {
  try {
    const clean = query
      .replace(/^(what is|who is|tell me about|explain|define|search for|search)\s+/i, '')
      .replace(/[?!.]+$/, '')
      .trim();
    if (!clean) return null;

    const searchRes = await fetch(
      `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
        clean
      )}&limit=1&namespace=0&format=json&origin=*`
    );
    if (!searchRes.ok) return null;
    const searchData = (await searchRes.json()) as [string, string[], string[], string[]];
    const topTitle = searchData?.[1]?.[0];
    if (!topTitle) return null;

    const sumRes = await fetch(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topTitle)}`
    );
    if (!sumRes.ok) return null;
    const sumData = (await sumRes.json()) as {
      title?: string;
      extract?: string;
      content_urls?: { mobile?: { page?: string }; desktop?: { page?: string } };
    };

    const pageUrl =
      sumData.content_urls?.mobile?.page ??
      sumData.content_urls?.desktop?.page ??
      `https://en.m.wikipedia.org/wiki/${encodeURIComponent(topTitle)}`;

    return {
      title: sumData.title ?? topTitle,
      extract:
        sumData.extract && sumData.extract.length > 260
          ? `${sumData.extract.slice(0, 257)}...`
          : sumData.extract ?? `Found Wikipedia article for ${topTitle}.`,
      url: pageUrl,
    };
  } catch {
    return null;
  }
}

export const NovaAIWindow: React.FC<NovaAIWindowProps> = ({ onCommand }) => {
  const [messages, setMessages] = useState<AIMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Hi! Tap Mic to speak or tap Ask below. I can search the web into your Spatial Browser, switch Follow-Me/Anchored, resize windows, or answer questions.',
    },
  ]);
  const [isListening, setIsListening] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [askSheetOpen, setAskSheetOpen] = useState(false);
  const [draftPrompt, setDraftPrompt] = useState('');

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const speechSupported = Boolean(getSpeechRecognitionCtor());

  const speakText = (text: string) => {
    if (!speakReplies || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.05;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore speech synthesis restrictions
    }
  };

  const pushMessage = (msg: Omit<AIMessage, 'id'>) => {
    setMessages((prev) => [
      ...prev.slice(-14),
      { ...msg, id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}` },
    ]);
    window.setTimeout(() => {
      feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, 40);
  };

  const handlePrompt = async (raw: string) => {
    const text = raw.trim();
    if (!text) return;

    setAskSheetOpen(false);
    setDraftPrompt('');
    pushMessage({ role: 'user', text });

    const lower = text.toLowerCase();

    // 1. Direct Spatial OS Commands
    if (/\bfollow\s*me\b|\bfollow mode\b/.test(lower)) {
      onCommand({ type: 'set-mode', mode: 'follow-me' });
      const reply = 'Switched active window to Follow-Me mode.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    if (/\banchor\b|\broom anchor|\bpin window\b|\block window\b/.test(lower)) {
      onCommand({ type: 'set-mode', mode: 'room-anchored' });
      const reply = 'Pinned active window in Room-Anchored mode.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    if (/\b(bigger|larger|zoom in|scale up|increase size)\b/.test(lower)) {
      onCommand({ type: 'scale-focused', delta: 0.16 });
      const reply = 'Made the active window larger.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    if (/\b(smaller|shrink|zoom out|scale down|decrease size)\b/.test(lower)) {
      onCommand({ type: 'scale-focused', delta: -0.16 });
      const reply = 'Made the active window smaller.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    if (/\b(recenter|center room|reset view)\b/.test(lower)) {
      onCommand({ type: 'recenter' });
      const reply = 'Recentered your spatial workspace right in front of you.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    if (/\bsave layout\b|\bsave workspace\b/.test(lower)) {
      onCommand({ type: 'save-layout' });
      const reply = 'Saved your current spatial workspace layout.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    if (/\brestore layout\b|\bload layout\b/.test(lower)) {
      onCommand({ type: 'restore-layout' });
      const reply = 'Restored your saved workspace layout.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    if (/\b(switch camera|flip camera|ultra wide|front camera)\b/.test(lower)) {
      onCommand({ type: 'cycle-lens' });
      const reply = 'Switched camera lens.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    if (/\bopen video\b|\bcinema\b|\bvideo player\b/.test(lower)) {
      onCommand({ type: 'launch-app', appType: 'video' });
      const reply = 'Opened Spatial Cinema.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    if (/\bclose browser\b/.test(lower)) {
      onCommand({ type: 'close-app', appType: 'browser' });
      const reply = 'Closed Spatial Browser.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    if (/\bclose video\b/.test(lower)) {
      onCommand({ type: 'close-app', appType: 'video' });
      const reply = 'Closed Spatial Cinema.';
      pushMessage({ role: 'assistant', text: reply });
      speakText(reply);
      return;
    }

    // Direct URL or "open <website>" / "search <topic>" into Spatial Browser
    const urlMatch = text.match(/(?:https?:\/\/)?([a-z0-9-]+\.[a-z]{2,}(?:\/\S*)?)/i);
    if (urlMatch && /\b(open|go to|visit|load|browse)\b/i.test(lower)) {
      const target = /^https?:\/\//i.test(urlMatch[0])
        ? urlMatch[0]
        : `https://${urlMatch[0]}`;
      onCommand({ type: 'open-url', url: target });
      const reply = `Opened ${urlMatch[1]} in Spatial Browser.`;
      pushMessage({ role: 'assistant', text: reply, actionUrl: target, actionLabel: 'Reload in Browser' });
      speakText(reply);
      return;
    }

    if (/^(search|find|look up|open)\s+/i.test(lower)) {
      const q = text.replace(/^(search|find|look up|open)\s+(for\s+)?/i, '').trim();
      if (q === 'browser' || q === 'spatial browser') {
        onCommand({ type: 'launch-app', appType: 'browser' });
        const reply = 'Opened Spatial Browser.';
        pushMessage({ role: 'assistant', text: reply });
        speakText(reply);
        return;
      }
      if (q) {
        setIsThinking(true);
        const wiki = await fetchWikipediaAnswer(q);
        setIsThinking(false);
        const targetUrl =
          wiki?.url ??
          `https://en.m.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`;
        onCommand({ type: 'open-url', url: targetUrl });
        const reply = wiki
          ? `Opened "${wiki.title}" in Spatial Browser. ${wiki.extract}`
          : `Searching "${q}" in Spatial Browser.`;
        pushMessage({
          role: 'assistant',
          text: reply,
          actionUrl: targetUrl,
          actionLabel: 'Focus in Browser',
        });
        speakText(wiki ? wiki.extract : reply);
        return;
      }
    }

    // 2. General knowledge question -> Live Wikipedia Knowledge Lookup
    setIsThinking(true);
    const answer = await fetchWikipediaAnswer(text);
    setIsThinking(false);

    if (answer) {
      pushMessage({
        role: 'assistant',
        text: `${answer.title}: ${answer.extract}`,
        actionUrl: answer.url,
        actionLabel: 'Open in Browser',
      });
      speakText(answer.extract);
    } else {
      const searchUrl = `https://en.m.wikipedia.org/w/index.php?search=${encodeURIComponent(
        text
      )}`;
      const fallback = `I couldn't find an instant summary for "${text}". Tap below to search it in Spatial Browser, or try commands like "Follow me", "Anchor", "Bigger", or "Open video".`;
      pushMessage({
        role: 'assistant',
        text: fallback,
        actionUrl: searchUrl,
        actionLabel: 'Search in Browser',
      });
      speakText(fallback);
    }
  };

  const toggleVoice = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      pushMessage({
        role: 'assistant',
        text: 'Voice recognition is not available in this browser — tap the Ask bar below to type instead.',
      });
      return;
    }

    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = navigator.language || 'en-US';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript ?? '';
        setIsListening(false);
        if (transcript.trim()) {
          void handlePrompt(transcript);
        }
      };
      rec.onerror = () => {
        setIsListening(false);
      };
      rec.onend = () => {
        setIsListening(false);
      };
      recognitionRef.current = rec;
      setIsListening(true);
      rec.start();
    } catch {
      setIsListening(false);
    }
  };

  const openAskSheet = () => {
    setAskSheetOpen(true);
    window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
  };

  return (
    <div className="nova-ai-app" onPointerDown={(e) => e.stopPropagation()}>
      {/* Quick Spatial AI Action Pills */}
      <div className="nova-ai-quick-bar">
        <button
          type="button"
          className="nova-ai-chip"
          onClick={() => void handlePrompt('Follow me')}
        >
          <Compass size={12} />
          <span>Follow</span>
        </button>
        <button
          type="button"
          className="nova-ai-chip"
          onClick={() => void handlePrompt('Anchor window')}
        >
          <Anchor size={12} />
          <span>Anchor</span>
        </button>
        <button
          type="button"
          className="nova-ai-chip"
          onClick={() => void handlePrompt('Bigger')}
        >
          <Maximize2 size={12} />
          <span>Bigger</span>
        </button>
        <button
          type="button"
          className="nova-ai-chip"
          onClick={() => void handlePrompt('Open video')}
        >
          <Film size={12} />
          <span>Video</span>
        </button>
        <button
          type="button"
          className={`nova-ai-chip ${speakReplies ? 'is-active' : ''}`}
          onClick={() => setSpeakReplies((s) => !s)}
          title="Toggle Voice Readout"
        >
          {speakReplies ? <Volume2 size={12} /> : <VolumeX size={12} />}
          <span>Voice</span>
        </button>
      </div>

      {/* Conversation Feed */}
      <div className="nova-ai-feed">
        {messages.map((m) => (
          <div key={m.id} className={`nova-ai-bubble is-${m.role}`}>
            <p>{m.text}</p>
            {m.actionUrl && (
              <button
                type="button"
                className="nova-ai-open-btn"
                onClick={() => onCommand({ type: 'open-url', url: m.actionUrl! })}
              >
                <Globe size={12} />
                <span>{m.actionLabel ?? 'Open in Browser'}</span>
              </button>
            )}
          </div>
        ))}
        {isThinking && (
          <div className="nova-ai-bubble is-assistant">
            <p className="nova-ai-thinking">Searching live knowledge...</p>
          </div>
        )}
        <div ref={feedEndRef} />
      </div>

      {/* Bottom Voice + Ask Bar */}
      <div className="nova-ai-composer">
        <button
          type="button"
          className={`nova-ai-mic-btn ${isListening ? 'is-listening' : ''}`}
          onClick={toggleVoice}
          disabled={!speechSupported}
          title={speechSupported ? 'Speak to NOVA AI' : 'Voice unavailable'}
          aria-label="Voice Command"
        >
          {isListening ? <MicOff size={16} /> : <Mic size={16} />}
        </button>

        <button
          type="button"
          className="nova-ai-ask-trigger"
          onClick={openAskSheet}
        >
          <Sparkles size={13} />
          <span>{isListening ? 'Listening...' : 'Ask NOVA AI or search...'}</span>
        </button>
      </div>

      {/* Flat Screen-Space Ask Sheet (zero iOS CSS3D input bugs) */}
      {askSheetOpen &&
        createPortal(
          <div
            className="nova-search-sheet-backdrop"
            onClick={() => setAskSheetOpen(false)}
          >
            <div
              className="nova-search-sheet"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="nova-search-sheet-header">
                <span>Ask NOVA AI</span>
                <button
                  type="button"
                  className="nova-sheet-icon-btn"
                  onClick={() => setAskSheetOpen(false)}
                  aria-label="Close NOVA AI prompt"
                >
                  <X size={15} />
                </button>
              </div>

              <form
                className="nova-search-sheet-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handlePrompt(draftPrompt);
                }}
              >
                <Search size={16} className="nova-url-icon" />
                <input
                  ref={inputRef}
                  type="text"
                  className="nova-search-sheet-input"
                  value={draftPrompt}
                  onChange={(e) => setDraftPrompt(e.target.value)}
                  placeholder='Try "Search Mars" or "What is quantum physics?"'
                />
                <button type="submit" className="nova-search-sheet-go">
                  <Send size={14} />
                </button>
              </form>

              <div className="nova-search-quick-row">
                {[
                  'Search Spatial Computing',
                  'What is Apple Vision Pro?',
                  'Follow me',
                  'Center room',
                ].map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    className="nova-search-chip"
                    onClick={() => void handlePrompt(sample)}
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
