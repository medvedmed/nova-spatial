import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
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
  ShieldAlert,
  Delete,
  CornerDownLeft,
  Keyboard,
} from 'lucide-react';

interface BrowserWindowProps {
  initialUrl?: string;
  stereoMode?: boolean;
  onUrlChange?: (url: string) => void;
}

interface BrowserTab {
  id: string;
  title: string;
  url: string;
  history: string[];
  historyIndex: number;
}

const KNOWN_EMBED_BLOCKED_HOSTS = [
  'google.com',
  'youtube.com',
  'youtu.be',
  'apple.com',
  'github.com',
  'x.com',
  'twitter.com',
  'instagram.com',
  'facebook.com',
  'reddit.com',
  'linkedin.com',
  'amazon.com',
  'netflix.com',
  'tiktok.com',
];

const EMBEDDABLE_QUICK_LINKS = [
  {
    label: 'Wikipedia',
    subtitle: 'en.m.wikipedia.org',
    url: 'https://en.m.wikipedia.org/wiki/Spatial_computing',
    icon: BookOpen,
  },
  {
    label: 'OpenStreetMap',
    subtitle: 'Interactive Map',
    url: 'https://www.openstreetmap.org/export/embed.html?bbox=-122.52%2C37.70%2C-122.35%2C37.82&layer=mapnik',
    icon: Map,
  },
  {
    label: 'Three.js',
    subtitle: 'threejs.org/examples',
    url: 'https://threejs.org/examples/',
    icon: Box,
  },
  {
    label: 'Immersive Web',
    subtitle: 'immersiveweb.dev',
    url: 'https://immersiveweb.dev/',
    icon: Compass,
  },
];

const KEY_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm', '.', '/'],
];

function labelForUrl(url: string): string {
  if (url === 'nova://start') return 'Start';
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '').replace(/^en\.m\./, '');
  } catch {
    return 'Web';
  }
}

function isLikelyEmbedBlocked(url: string): boolean {
  if (url === 'nova://start') return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return KNOWN_EMBED_BLOCKED_HOSTS.some(
      (blocked) => host === blocked || host.endsWith(`.${blocked}`)
    );
  } catch {
    return false;
  }
}

export const BrowserWindow: React.FC<BrowserWindowProps> = ({
  initialUrl = 'nova://start',
  stereoMode = false,
  onUrlChange,
}) => {
  const normalizedInitial =
    initialUrl === 'nova://portal' ? 'nova://start' : initialUrl;

  const [tabs, setTabs] = useState<BrowserTab[]>([
    {
      id: 'tab-1',
      title: labelForUrl(normalizedInitial),
      url: normalizedInitial,
      history: [normalizedInitial],
      historyIndex: 0,
    },
  ]);
  const [activeTabId, setActiveTabId] = useState('tab-1');
  const [draftQuery, setDraftQuery] = useState(
    normalizedInitial === 'nova://start' ? '' : normalizedInitial
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [showSpatialKeys, setShowSpatialKeys] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [iframeLoadError, setIframeLoadError] = useState(false);
  const nativeInputRef = useRef<HTMLInputElement | null>(null);
  const lastExternalUrlRef = useRef<string>(normalizedInitial);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const canGoBack = activeTab.historyIndex > 0;
  const canGoForward = activeTab.historyIndex < activeTab.history.length - 1;
  const embedBlocked = isLikelyEmbedBlocked(activeTab.url) || iframeLoadError;

  React.useEffect(() => {
    if (
      normalizedInitial &&
      normalizedInitial !== lastExternalUrlRef.current &&
      normalizedInitial !== activeTab.url
    ) {
      lastExternalUrlRef.current = normalizedInitial;
      setIframeLoadError(false);
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== activeTab.id) return tab;
          const truncated = tab.history.slice(0, tab.historyIndex + 1);
          const nextHistory = [...truncated, normalizedInitial].slice(-15);
          return {
            ...tab,
            url: normalizedInitial,
            title: labelForUrl(normalizedInitial),
            history: nextHistory,
            historyIndex: nextHistory.length - 1,
          };
        })
      );
      setDraftQuery(normalizedInitial === 'nova://start' ? '' : normalizedInitial);
    }
  }, [normalizedInitial, activeTab.id, activeTab.url]);

  const commitNavigation = (targetUrl: string) => {
    setIframeLoadError(false);
    setSearchOpen(false);
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.id !== activeTab.id) return tab;
        const truncated = tab.history.slice(0, tab.historyIndex + 1);
        const nextHistory = [...truncated, targetUrl].slice(-15);
        return {
          ...tab,
          url: targetUrl,
          title: labelForUrl(targetUrl),
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
        };
      })
    );
    setDraftQuery(targetUrl === 'nova://start' ? '' : targetUrl);
    onUrlChange?.(targetUrl);
  };

  const navigateTo = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'nova://start') {
      commitNavigation('nova://start');
      return;
    }

    let target = trimmed;
    if (/^https?:\/\//i.test(trimmed)) {
      target = trimmed;
    } else if (trimmed.includes('.') && !trimmed.includes(' ')) {
      target = `https://${trimmed}`;
    } else {
      target = `https://en.m.wikipedia.org/w/index.php?search=${encodeURIComponent(
        trimmed
      )}`;
    }

    commitNavigation(target);
  };

  const openSearchSheet = (withSpatialKeys = true) => {
    setDraftQuery(activeTab.url === 'nova://start' ? '' : activeTab.url);
    setShowSpatialKeys(withSpatialKeys);
    setSearchOpen(true);
  };

  const handleBack = () => {
    if (!canGoBack) return;
    setIframeLoadError(false);
    const nextIdx = activeTab.historyIndex - 1;
    const prevUrl = activeTab.history[nextIdx];
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id === activeTab.id
          ? {
              ...tab,
              url: prevUrl,
              title: labelForUrl(prevUrl),
              historyIndex: nextIdx,
            }
          : tab
      )
    );
    setDraftQuery(prevUrl === 'nova://start' ? '' : prevUrl);
    onUrlChange?.(prevUrl);
  };

  const handleForward = () => {
    if (!canGoForward) return;
    setIframeLoadError(false);
    const nextIdx = activeTab.historyIndex + 1;
    const nextUrl = activeTab.history[nextIdx];
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id === activeTab.id
          ? {
              ...tab,
              url: nextUrl,
              title: labelForUrl(nextUrl),
              historyIndex: nextIdx,
            }
          : tab
      )
    );
    setDraftQuery(nextUrl === 'nova://start' ? '' : nextUrl);
    onUrlChange?.(nextUrl);
  };

  const handleAddTab = () => {
    setIframeLoadError(false);
    const id = `tab-${Date.now().toString(36)}`;
    const nextTab: BrowserTab = {
      id,
      title: 'Start',
      url: 'nova://start',
      history: ['nova://start'],
      historyIndex: 0,
    };
    setTabs((prev) => [...prev, nextTab]);
    setActiveTabId(id);
    setDraftQuery('');
  };

  const handleCloseTab = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setIframeLoadError(false);
    if (tabs.length <= 1) {
      commitNavigation('nova://start');
      return;
    }
    const remaining = tabs.filter((t) => t.id !== id);
    setTabs(remaining);
    if (activeTabId === id) {
      const next = remaining[remaining.length - 1];
      setActiveTabId(next.id);
      setDraftQuery(next.url === 'nova://start' ? '' : next.url);
    }
  };

  const handleSelectTab = (tab: BrowserTab) => {
    setIframeLoadError(false);
    setActiveTabId(tab.id);
    setDraftQuery(tab.url === 'nova://start' ? '' : tab.url);
  };

  const handleSheetSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    navigateTo(draftQuery);
  };

  const displayAddress =
    activeTab.url === 'nova://start'
      ? 'Tap or pinch to search / enter URL...'
      : activeTab.url.replace(/^https?:\/\//, '');

  return (
    <div
      className="nova-browser-app"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Tab Strip */}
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
          aria-label="New Tab"
        >
          <Plus size={14} />
        </button>
      </div>

      {/* Navigation Toolbar: Back, Forward, Clickable Search Bar Button, Refresh */}
      <div className="nova-browser-toolbar">
        <button
          type="button"
          className="nova-glass-icon-btn"
          onClick={handleBack}
          disabled={!canGoBack}
          data-spatial-label="Back"
          title="Back"
          aria-label="Back"
        >
          <ArrowLeft size={15} />
        </button>

        <button
          type="button"
          className="nova-glass-icon-btn"
          onClick={handleForward}
          disabled={!canGoForward}
          data-spatial-label="Forward"
          title="Forward"
          aria-label="Forward"
        >
          <ArrowRight size={15} />
        </button>

        {/* Dedicated clickable search trigger (avoids iOS CSS3D <input> focus bug) */}
        <button
          type="button"
          className="nova-browser-search-trigger"
          data-spatial-label="Search"
          onClick={() => openSearchSheet(true)}
          aria-label="Search or enter URL"
        >
          <Search size={13} className="nova-url-icon" />
          <span
            className={`nova-search-trigger-text ${
              activeTab.url === 'nova://start' ? 'is-placeholder' : ''
            }`}
          >
            {displayAddress}
          </span>
        </button>

        <button
          type="button"
          className="nova-glass-icon-btn"
          onClick={() => {
            setIframeLoadError(false);
            setReloadKey((k) => k + 1);
          }}
          data-spatial-label="Refresh"
          title="Refresh"
          aria-label="Refresh"
        >
          <RotateCw size={14} />
        </button>
      </div>

      {/* Browser Viewport (strictly clipped inside window bounds) */}
      <div className="nova-browser-viewport">
        {activeTab.url === 'nova://start' ? (
          <div className="nova-portal-home">
            <div className="nova-portal-hero">
              <h2>NOVA Browser</h2>
              <p>
                Tap or pinch the search bar above to type a URL or search
                Wikipedia, or open an embeddable site below.
              </p>
            </div>

            <div className="nova-portal-grid">
              {EMBEDDABLE_QUICK_LINKS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.url}
                    type="button"
                    className="nova-portal-card"
                    onClick={() => navigateTo(item.url)}
                  >
                    <span className="nova-portal-card-icon">
                      <Icon size={16} />
                    </span>
                    <div>
                      <strong>{item.label}</strong>
                      <span>{item.subtitle}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : embedBlocked ? (
          <div className="nova-embed-blocked">
            <ShieldAlert size={26} className="nova-blocked-icon" />
            <h3>Embedded Viewing Restricted</h3>
            <p>
              <strong>{labelForUrl(activeTab.url)}</strong> blocks embedded
              iframes (<code>X-Frame-Options</code> / CSP). You can open it
              directly in Safari or return to the previous page.
            </p>
            <div className="nova-blocked-actions">
              <a
                href={activeTab.url}
                target="_blank"
                rel="noopener noreferrer"
                className="nova-blocked-primary"
              >
                <ExternalLink size={14} />
                <span>Open in Safari</span>
              </a>
              <button
                type="button"
                className="nova-blocked-secondary"
                onClick={handleBack}
                disabled={!canGoBack}
              >
                Go Back
              </button>
            </div>
          </div>
        ) : (
          <div className="nova-iframe-wrapper">
            <iframe
              key={`${activeTab.id}-${activeTab.url}-${reloadKey}`}
              src={activeTab.url}
              title="Spatial Browser Viewport"
              className="nova-browser-iframe"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              onError={() => setIframeLoadError(true)}
            />
            <div className="nova-iframe-fallback-strip">
              <span>Blocked by site?</span>
              <a
                href={activeTab.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open in Safari
              </a>
            </div>
          </div>
        )}
      </div>

      {/* Flat Screen-Space Floating Glass Search & URL Sheet (Dual-Eye in VR Mode!) */}
      {searchOpen &&
        createPortal(
          (() => {
            const renderCard = (isClone = false) => (
              <div
                className="nova-search-sheet"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="nova-search-sheet-header">
                  <span>Search or Enter Website</span>
                  <div className="nova-search-sheet-actions">
                    <button
                      type="button"
                      className={`nova-sheet-icon-btn ${
                        showSpatialKeys ? 'is-active' : ''
                      }`}
                      onClick={() => setShowSpatialKeys((v) => !v)}
                      title="Toggle On-Screen Spatial Hand Keyboard"
                    >
                      <Keyboard size={15} />
                    </button>
                    <button
                      type="button"
                      className="nova-sheet-icon-btn"
                      onClick={() => setSearchOpen(false)}
                      aria-label="Close search bar"
                    >
                      <X size={15} />
                    </button>
                  </div>
                </div>

                <form className="nova-search-sheet-form" onSubmit={handleSheetSubmit}>
                  <Search size={16} className="nova-url-icon" />
                  <input
                    ref={isClone ? undefined : nativeInputRef}
                    type="text"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    className="nova-search-sheet-input"
                    value={draftQuery}
                    onChange={(e) => setDraftQuery(e.target.value)}
                    placeholder="Type website or search term..."
                  />
                  {draftQuery && (
                    <button
                      type="button"
                      className="nova-sheet-clear-btn"
                      onClick={() => setDraftQuery('')}
                      aria-label="Clear text"
                    >
                      <X size={14} />
                    </button>
                  )}
                  <button type="submit" className="nova-search-sheet-go">
                    Go
                  </button>
                </form>

                <div className="nova-search-quick-row">
                  {EMBEDDABLE_QUICK_LINKS.map((item) => (
                    <button
                      key={item.url}
                      type="button"
                      className="nova-search-chip"
                      onClick={() => navigateTo(item.url)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {showSpatialKeys && (
                  <div className="nova-spatial-keyboard">
                    {KEY_ROWS.map((row, rIdx) => (
                      <div key={rIdx} className="nova-key-row">
                        {row.map((ch) => (
                          <button
                            key={ch}
                            type="button"
                            className="nova-key-btn"
                            onClick={() => setDraftQuery((q) => q + ch)}
                          >
                            {ch}
                          </button>
                        ))}
                      </div>
                    ))}
                    <div className="nova-key-row">
                      <button
                        type="button"
                        className="nova-key-btn is-wide"
                        onClick={() => setDraftQuery((q) => q + '.com')}
                      >
                        .com
                      </button>
                      <button
                        type="button"
                        className="nova-key-btn is-space"
                        onClick={() => setDraftQuery((q) => q + ' ')}
                      >
                        Space
                      </button>
                      <button
                        type="button"
                        className="nova-key-btn is-wide"
                        onClick={() => setDraftQuery((q) => q.slice(0, -1))}
                        aria-label="Backspace"
                      >
                        <Delete size={14} />
                      </button>
                      <button
                        type="button"
                        className="nova-key-btn is-go"
                        onClick={() => navigateTo(draftQuery)}
                      >
                        <CornerDownLeft size={14} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );

            return (
              <div
                className={`nova-search-sheet-backdrop ${stereoMode ? 'is-stereo' : ''}`}
                onClick={() => setSearchOpen(false)}
              >
                {stereoMode ? (
                  <>
                    <div className="nova-search-sheet-eye is-left-eye">
                      {renderCard(false)}
                    </div>
                    <div
                      className="nova-search-sheet-eye is-right-eye"
                      aria-hidden="true"
                    >
                      {renderCard(true)}
                    </div>
                  </>
                ) : (
                  renderCard(false)
                )}
              </div>
            );
          })(),
          document.body
        )}
    </div>
  );
};
