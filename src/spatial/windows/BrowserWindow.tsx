import React, { useState } from 'react';
import { ArrowLeft, Globe, RotateCw, ExternalLink, Sparkles } from 'lucide-react';

interface BrowserWindowProps {
  initialUrl?: string;
  onUrlChange?: (url: string) => void;
}

const BOOKMARKS = [
  { label: 'NOVA Portal', url: 'nova://portal' },
  { label: 'Wikipedia', url: 'https://en.m.wikipedia.org/wiki/Spatial_computing' },
  { label: 'Three.js', url: 'https://threejs.org' },
  { label: 'WebXR Docs', url: 'https://developer.mozilla.org/en-US/docs/Web/API/WebXR_Device_API' },
];

export const BrowserWindow: React.FC<BrowserWindowProps> = ({
  initialUrl = 'nova://portal',
  onUrlChange,
}) => {
  const [urlInput, setUrlInput] = useState(initialUrl);
  const [activeUrl, setActiveUrl] = useState(initialUrl);
  const [history, setHistory] = useState<string[]>([initialUrl]);
  const [reloadKey, setReloadKey] = useState(0);

  const navigateTo = (raw: string) => {
    let target = raw.trim();
    if (!target) return;
    if (!target.startsWith('nova://') && !/^https?:\/\//i.test(target)) {
      target = `https://${target}`;
    }
    setUrlInput(target);
    setActiveUrl(target);
    setHistory((prev) => [...prev.slice(-12), target]);
    onUrlChange?.(target);
  };

  const handleBack = () => {
    if (history.length <= 1) return;
    const nextHistory = history.slice(0, -1);
    const prevUrl = nextHistory[nextHistory.length - 1];
    setHistory(nextHistory);
    setUrlInput(prevUrl);
    setActiveUrl(prevUrl);
    onUrlChange?.(prevUrl);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    navigateTo(urlInput);
  };

  return (
    <div className="nova-browser-app">
      <div className="nova-browser-toolbar">
        <button
          type="button"
          className="nova-glass-icon-btn"
          onClick={handleBack}
          disabled={history.length <= 1}
          title="Back"
        >
          <ArrowLeft size={14} />
        </button>
        <button
          type="button"
          className="nova-glass-icon-btn"
          onClick={() => setReloadKey((k) => k + 1)}
          title="Reload"
        >
          <RotateCw size={14} />
        </button>

        <form className="nova-browser-url-form" onSubmit={handleSubmit}>
          <Globe size={13} className="nova-url-icon" />
          <input
            type="text"
            className="nova-browser-url-input"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Search or enter URL..."
            aria-label="Browser URL"
          />
        </form>

        {activeUrl !== 'nova://portal' && (
          <a
            href={activeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="nova-glass-icon-btn"
            title="Open in new tab"
          >
            <ExternalLink size={14} />
          </a>
        )}
      </div>

      <div className="nova-browser-bookmarks">
        {BOOKMARKS.map((bm) => (
          <button
            key={bm.url}
            type="button"
            className={`nova-bookmark-pill ${activeUrl === bm.url ? 'is-active' : ''}`}
            onClick={() => navigateTo(bm.url)}
          >
            {bm.label}
          </button>
        ))}
      </div>

      <div className="nova-browser-viewport">
        {activeUrl === 'nova://portal' ? (
          <div className="nova-portal-home">
            <div className="nova-portal-hero">
              <div className="nova-portal-badge">
                <Sparkles size={14} />
                <span>NOVA Spatial Web</span>
              </div>
              <h2>Spatial Computing, Everywhere.</h2>
              <p>
                Pin this window in your room or switch it to Follow-Me mode.
                Pinch to grab, use two-hand pinch to resize, or drag with touch.
              </p>
            </div>
            <div className="nova-portal-grid">
              {BOOKMARKS.slice(1).map((bm) => (
                <button
                  key={bm.url}
                  type="button"
                  className="nova-portal-card"
                  onClick={() => navigateTo(bm.url)}
                >
                  <Globe size={18} />
                  <div>
                    <strong>{bm.label}</strong>
                    <span>{bm.url.replace(/^https?:\/\//, '').split('/')[0]}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <iframe
            key={`${activeUrl}-${reloadKey}`}
            src={activeUrl}
            title="Spatial Browser Viewport"
            className="nova-browser-iframe"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
        )}
      </div>
    </div>
  );
};
