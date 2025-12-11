'use client';

import { useState, useEffect, useRef, FormEvent } from 'react';

interface Message {
  id: string;
  user_id: string;
  user_name: string;
  timestamp: string;
  message: string;
}

interface SearchResponse {
  query: string;
  total: number;
  page: number;
  page_size: number;
  results: Message[];
}

// When served from same origin, use relative URLs. Otherwise use env var.
const API_URL = process.env.NEXT_PUBLIC_API_URL || '';

export default function Home() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [latency, setLatency] = useState<number | null>(null);
  const [serverLatency, setServerLatency] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [preloadedResults, setPreloadedResults] = useState<SearchResponse | null>(null);
  const [preloadLatency, setPreloadLatency] = useState<number | null>(null);
  const [preloadServerLatency, setPreloadServerLatency] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Preload results as you type (but don't display them)
  useEffect(() => {
    if (!query.trim()) {
      setPreloadedResults(null);
      setPreloadLatency(null);
      setPreloadServerLatency(null);
      return;
    }

    // Cancel previous request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();

    const timer = setTimeout(async () => {
      const startTime = performance.now();
      try {
        const response = await fetch(
          `${API_URL}/search?q=${encodeURIComponent(query)}&page_size=50`,
          { signal: abortControllerRef.current!.signal }
        );
        
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const data: SearchResponse = await response.json();
        const endTime = performance.now();
        
        setPreloadedResults(data);
        setPreloadLatency(Math.round(endTime - startTime));
        setPreloadServerLatency(response.headers.get('x-response-time'));
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        // Silently fail preload
        setPreloadedResults(null);
      }
    }, 150); // Debounce

    return () => clearTimeout(timer);
  }, [query]);

  // Handle form submit (Enter key)
  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    
    if (!query.trim()) {
      setResults(null);
      setLatency(null);
      setServerLatency(null);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    // If we have preloaded results for this query, use them instantly
    if (preloadedResults && preloadedResults.query === query) {
      setResults(preloadedResults);
      setLatency(preloadLatency);
      setServerLatency(preloadServerLatency);
      setHasSearched(true);
      setLoading(false);
    } else {
      // Fallback: fetch fresh results
      const startTime = performance.now();
      fetch(`${API_URL}/search?q=${encodeURIComponent(query)}&page_size=50`)
        .then(async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = await response.json();
          const endTime = performance.now();
          setResults(data);
          setLatency(Math.round(endTime - startTime));
          setServerLatency(response.headers.get('x-response-time'));
          setHasSearched(true);
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : 'Search failed');
          setResults(null);
        })
        .finally(() => setLoading(false));
    }
  };

  // Focus input on load
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const formatTimestamp = (ts: string) => {
    const date = new Date(ts);
    return date.toLocaleString('en-US', {
      month: '2-digit',
      day: '2-digit',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).replace(',', '');
  };

  const highlightQuery = (text: string, q: string) => {
    if (!q.trim()) return text;
    const parts = text.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'));
    return parts.map((part, i) => 
      part.toLowerCase() === q.toLowerCase() 
        ? <span key={i} className="text-[#a0c93d] font-bold">{part}</span>
        : part
    );
  };


  return (
    <main className="min-h-screen p-4 md:p-8 max-w-4xl mx-auto">
      {/* CRT scanline effect */}
      <div className="crt-overlay" />

      {/* Header */}
      <header className="mb-8 border-b border-[#2a2a2a] pb-4">
        <h1 className="text-2xl font-bold text-[#a0c93d] mb-1 tracking-tight">
          /search/ - Message Archive
        </h1>
        <p className="text-[#666666] text-sm">
          Press <span className="text-[#789922]">Enter</span> to search • 
          <a href="/docs" className="text-[#789922] hover:text-[#a0c93d] ml-1 underline underline-offset-2">
            API Docs
          </a>
          <span className="text-[#4a5f15] ml-2">• 3349 records indexed</span>
        </p>
      </header>

      {/* Search Input */}
      <form onSubmit={handleSubmit} className="mb-6">
        <div className="flex items-center gap-2 bg-[#111111] border border-[#2a2a2a] p-3 rounded">
          <span className="text-[#4a5f15] select-none">&gt;</span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="search messages..."
            className="flex-1 bg-transparent outline-none text-[#a0c93d] placeholder-[#444444] font-mono"
            autoFocus
          />
          {loading && (
            <span className="text-[#4a5f15] animate-pulse">●</span>
          )}
          {query && !loading && (
            <span className="text-[#4a5f15]">⏎</span>
          )}
        </div>
        
        {/* Latency display */}
        {latency !== null && results && (
          <div className="mt-2 text-xs text-[#444444] flex gap-4">
            <span>
              Round-trip: <span className={latency < 50 ? 'text-[#a0c93d]' : latency < 100 ? 'text-[#789922]' : 'text-yellow-600'}>{latency}ms</span>
            </span>
            {serverLatency && (
              <span>
                Server: <span className="text-[#a0c93d]">{serverLatency}</span>
              </span>
            )}
            <span>
              Found: <span className="text-[#789922]">{results.total}</span> matches
            </span>
          </div>
        )}
      </form>

      {/* Error */}
      {error && (
        <div className="mb-4 p-3 bg-[#1a0a0a] border border-red-900 rounded text-red-500 text-sm">
          ERROR: {error}
        </div>
      )}

      {/* Results */}
      <div className="space-y-1">
        {results?.results.map((msg, index) => (
          <div
            key={msg.id}
            className="bg-[#111111] border-l-2 border-[#3d4f1f] p-3 hover:bg-[#1a1a1a] transition-colors animate-fade-in"
            style={{ animationDelay: `${index * 20}ms` }}
          >
            {/* Post header */}
            <div className="flex flex-wrap items-center gap-2 text-xs mb-2">
              <span className="text-[#789922] font-bold">{msg.user_name}</span>
              <span className="text-[#444444]">ID:{msg.user_id.slice(0, 8)}</span>
              <span className="text-[#444444]">{formatTimestamp(msg.timestamp)}</span>
              <span className="text-[#333333]">No.{msg.id.slice(0, 8)}</span>
            </div>
            
            {/* Message content - greentext style */}
            <div className="text-[#789922] leading-relaxed">
              <span className="text-[#4a5f15] select-none">&gt;</span>
              {highlightQuery(msg.message, query)}
            </div>
          </div>
        ))}

        {/* Empty state */}
        {!loading && hasSearched && results?.total === 0 && (
          <div className="text-center py-12 text-[#444444]">
            <p className="text-lg mb-2">No results found</p>
            <p className="text-sm">Try a different search term</p>
          </div>
        )}

        {/* Initial state */}
        {!hasSearched && (
          <div className="text-center py-12 text-[#444444]">
            <pre className="text-[#3d4f1f] text-xs mb-4 leading-tight">
{`
    ╔═══════════════════════════════════╗
    ║                                   ║
    ║   TYPE YOUR QUERY AND PRESS       ║
    ║   ENTER TO SEARCH                 ║
    ║                                   ║
    ╚═══════════════════════════════════╝
`}
            </pre>
            <p className="text-sm">
              <span className="text-[#4a5f15]">&gt;</span> Try: <span className="text-[#789922]">paris</span>, <span className="text-[#789922]">hotel</span>, <span className="text-[#789922]">booking</span>
            </p>
          </div>
        )}

        {/* Pagination hint */}
        {results && results.total > results.page_size && (
          <div className="text-center py-4 text-[#444444] text-sm">
            Showing {results.results.length} of {results.total} results
          </div>
        )}
      </div>

      {/* Footer */}
      <footer className="mt-12 pt-4 border-t border-[#2a2a2a] text-[#333333] text-xs text-center">
        Search Engine API • 
        <a href="/docs" className="text-[#4a5f15] hover:text-[#789922] ml-1">
          API Documentation
        </a>
         • Powered by FastAPI + Next.js
      </footer>
    </main>
  );
}
