import React, { useState } from 'react';
import {
  ArrowLeft,
  Globe,
  RotateCw,
  ExternalLink,
  Search,
  Plus,
  X,
  Compass,
  Map,
  BookOpen,
  Box,
} from 'lucide-react';

interface BrowserWindowProps {
  initialUrl?: string;
  onUrlChange?: (url: string) => void;
}

interface BrowserTab {
  id: string;
  title: string;
  url: string;
  history: string[];
}

const QUICK_APPS = [
  {
    label: 'Wikipedia',
    subtitle: 'Free Encyclopedia',
    url: 'https://en.m.wikipedia.org/wiki/Spatial_computing',
    icon: BookOpen,
  },
  {
    label: '3D Maps',
    subtitle: 'OpenStreetMap',
    url: 'https://www.openstreetmap.org/export/embed.html?bbox=-122.52%2C37.70%2C-122.35%2C37.82&layer=mapnik',
    icon: Map,
  },
  {
    label: 'Three.js',
    subtitle: 'WebGL Showcase',
    url: 'https://threejs.org/examples/',
    icon: Box,
  },
  {
    label: 'WebXR',
    subtitle: 'Spatial Docs',
    url: 'https://immersiveweb.dev/',
    icon: Compass,
  },
];

function labelForUrl(url: string): string {
  if (url === 'nova://portal') return 'Start Page';
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '').replace(/^en\.m\./, '');
  } catch {
    return 'Web';
  }
}

export const BrowserWindow: React.FC<BrowserWindowProps> = ({
  initialUrl = 'nova://portal',
  onUrlChange,
}) => {
  const [tabs, setTabs] = useState<BrowserTab[]>([
    {
      id: 'tab-1',
      title: labelForUrl(initialUrl),
      url: initialUrl,
      history: [initialUrl],
    },
  ]);
  const [activeTabId, setActiveTabId] = useState('tab-1');
  const [urlInput, setUrlInput] = useState(
    initialUrl === 'nova://portal' ? '' : initialUrl
  );
  const [reloadKey, setReloadKey] = useState(0);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  const navigateTo = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      updateActiveTab('nova://portal');
      return;
    }

    let target = trimmed;
    if (trimmed === 'nova://portal') {
      target = 'nova://portal';
    } else if (/^https?:\/\//i.test(trimmed)) {
      target = trimmed;
    } else if (trimmed.includes('.') && !trimmed.includes(' ')) {
      target = `https://${trimmed}`;
    } else {
      // Search query -> mobile Wikipedia search (loads cleanly inside iframes)
      target = `https://en.m.wikipedia.org/w/index.php?search=${encodeURIComponent(
        trimmed
      )}`;
    }

    updateActiveTab(target);
  };

  const updateActiveTab = (targetUrl: string) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id === activeTab.id
          ? {
              ...tab,
              url: targetUrl,
              title: labelForUrl(targetUrl),
              history: [...tab.history.slice(-10), targetUrl],
            }
          : tab
      )
    );
    setUrlInput(targetUrl === 'nova://portal' ? '' : targetUrl);
    onUrlChange?.(targetUrl);
  };

  const handleBack = () => {
    if (activeTab.history.length <= 1) return;
    const nextHistory = activeTab.history.slice(0, -1);
    const prevUrl = nextHistory[nextHistory.length - 1];
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id === activeTab.id
          ? {
              ...tab,
              url: prevUrl,
              title: labelForUrl(prevUrl),
              history: nextHistory,
            }
          : tab
      )
    );
    setUrlInput(prevUrl === 'nova://portal' ? '' : prevUrl);
    onUrlChange?.(prevUrl);
  };

  const handleAddTab = () => {
    const id = `tab-${Date.now().toString(36)}`;
    const nextTab: BrowserTab = {
      id,
      title: 'Start Page',
      url: 'nova://portal',
      history: ['nova://portal'],
    };
    setTabs((prev) => [...prev, nextTab]);
    setActiveTabId(id);
    setUrlInput('');
  };

  const handleCloseTab = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (tabs.length <= 1) {
      updateActiveTab('nova://portal');
      return;
    }
    const remaining = tabs.filter((t) => t.id !== id);
    setTabs(remaining);
    if (activeTabId === id) {
      const next = remaining[remaining.length - 1];
      setActiveTabId(next.id);
      setUrlInput(next.url === 'nova://portal' ? '' : next.url);
    }
  };

  const handleSelectTab = (tab: BrowserTab) => {
    setActiveTabId(tab.id);
    setUrlInput(tab.url === 'nova://portal' ? '' : tab.url);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    navigateTo(urlInput);
  };

  return (
    <div className="nova-browser-app">
      {/* VisionOS-style Tab Strip */}
      <div className="nova-browser-tabs">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`nova-tab-pill ${tab.id === activeTab.id ? 'is-active' : ''}`}
            onClick={() => handleSelectTab(tab)}
          >
            <Globe size={11} />
            <span>{tab.title}</span>
            {tabs.length > 1 && (
              <span
                className="nova-tab-close"
                onClick={(e) => handleCloseTab(tab.id, e)}
              >
                <X size={10} />
              </span>
            )}
          </button>
        ))}
        <button
          type="button"
          className="nova-tab-add-btn"
          onClick={handleAddTab}
          title="New Tab"
        >
          <Plus size={13} />
        </button>
      </div>

      {/* Address & Search Bar */}
      <div className="nova-browser-toolbar">
        <button
          type="button"
          className="nova-glass-icon-btn"
          onClick={handleBack}
          disabled={activeTab.history.length <= 1}
          title="Back"
        >
          <ArrowLeft size={14} />
        </button>

        <form className="nova-browser-url-form" onSubmit={handleSubmit}>
          <Search size={13} className="nova-url-icon" />
          <input
            type="text"
            className="nova-browser-url-input"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Search or enter website..."
            aria-label="Browser search or URL"
          />
        </form>

        <button
          type="button"
          className="nova-glass-icon-btn"
          onClick={() => setReloadKey((k) => k + 1)}
          title="Reload"
        >
          <RotateCw size={13} />
        </button>

        {activeTab.url !== 'nova://portal' && (
          <a
            href={activeTab.url}
            target="_blank"
            rel="noopener noreferrer"
            className="nova-glass-icon-btn"
            title="Open in Safari"
          >
            <ExternalLink size={13} />
          </a>
        )}
      </div>

      {/* Viewport */}
      <div className="nova-browser-viewport">
        {activeTab.url === 'nova://portal' ? (
          <div className="nova-portal-home">
            <div className="nova-portal-hero">
              <div className="nova-portal-clock">
                {new Date().toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </div>
              <h2>NOVA Spatial Web</h2>
              <p>
                Pinch any card to open, pinch empty space on this window to move
                it in 3D, or use two-hand pinch to resize.
              </p>
            </div>

            <div className="nova-portal-grid">
              {QUICK_APPS.map((app) => {
                const Icon = app.icon;
                return (
                  <button
                    key={app.url}
                    type="button"
                    className="nova-portal-card"
                    onClick={() => navigateTo(app.url)}
                  >
                    <span className="nova-portal-card-icon">
                      <Icon size={16} />
                    </span>
                    <div>
                      <strong>{app.label}</strong>
                      <span>{app.subtitle}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <iframe
            key={`${activeTab.id}-${activeTab.url}-${reloadKey}`}
            src={activeTab.url}
            title="Spatial Browser Viewport"
            className="nova-browser-iframe"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
        )}
      </div>
    </div>
  );
};
