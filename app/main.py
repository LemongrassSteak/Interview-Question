"""
Search Engine API
A fast, in-memory search service built on top of an external messages API.
"""

import asyncio
import re
import time
from collections import defaultdict
from contextlib import asynccontextmanager
from typing import Optional

import os
from pathlib import Path

import httpx
from fastapi import FastAPI, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel


# =============================================================================
# Configuration
# =============================================================================

SOURCE_API_BASE = "https://november7-730026606190.europe-west1.run.app"
MESSAGES_ENDPOINT = f"{SOURCE_API_BASE}/messages/"
REFRESH_INTERVAL_SECONDS = 300  # Refresh data every 5 minutes


# =============================================================================
# Data Models
# =============================================================================

class Message(BaseModel):
    id: str
    user_id: str
    user_name: str
    timestamp: str
    message: str


class SearchResponse(BaseModel):
    query: str
    total: int
    page: int
    page_size: int
    results: list[Message]


class HealthResponse(BaseModel):
    status: str
    messages_loaded: int
    index_terms: int


# =============================================================================
# Search Index
# =============================================================================

class SearchIndex:
    """
    In-memory inverted index for fast full-text search.
    
    Architecture:
    - Stores all messages in a dict keyed by ID for O(1) lookup
    - Builds an inverted index: word -> set of message IDs
    - Search performs set intersection for multi-word queries
    - Pre-computes lowercase text for case-insensitive matching
    """
    
    def __init__(self):
        self.messages: dict[str, Message] = {}
        self.messages_list: list[Message] = []  # For ordering
        self.inverted_index: dict[str, set[str]] = defaultdict(set)
        self.last_refresh: float = 0
        self._lock = asyncio.Lock()
    
    def _tokenize(self, text: str) -> list[str]:
        """Extract searchable tokens from text."""
        # Convert to lowercase and split on non-alphanumeric chars
        text = text.lower()
        tokens = re.findall(r'[a-z0-9]+', text)
        return tokens
    
    def build(self, messages: list[dict]):
        """Build the search index from a list of messages."""
        new_messages = {}
        new_messages_list = []
        new_index = defaultdict(set)
        
        for msg_data in messages:
            msg = Message(**msg_data)
            new_messages[msg.id] = msg
            new_messages_list.append(msg)
            
            # Index the message text and user name
            searchable_text = f"{msg.message} {msg.user_name}"
            tokens = self._tokenize(searchable_text)
            
            for token in tokens:
                new_index[token].add(msg.id)
                # Also index prefixes for partial matching (optional)
                # for i in range(3, len(token) + 1):
                #     new_index[token[:i]].add(msg.id)
        
        # Atomic swap
        self.messages = new_messages
        self.messages_list = new_messages_list
        self.inverted_index = new_index
        self.last_refresh = time.time()
    
    def search(self, query: str, page: int = 1, page_size: int = 20) -> SearchResponse:
        """
        Search for messages matching the query.
        
        Uses set intersection for AND semantics on multi-word queries.
        Returns paginated results.
        """
        start_time = time.perf_counter()
        
        tokens = self._tokenize(query)
        
        if not tokens:
            # Empty query returns all messages (paginated)
            matching_messages = self.messages_list
        else:
            # Find messages containing ALL query tokens (AND semantics)
            matching_ids: Optional[set[str]] = None
            
            for token in tokens:
                # Exact match first
                token_matches = self.inverted_index.get(token, set()).copy()
                
                # Also match words that START with the query token (prefix search)
                # e.g., "par" matches "paris", "parking", etc.
                if len(token) >= 2:  # Only prefix match for 2+ char tokens
                    for indexed_token, ids in self.inverted_index.items():
                        if indexed_token.startswith(token) and indexed_token != token:
                            token_matches |= ids
                
                if matching_ids is None:
                    matching_ids = token_matches
                else:
                    matching_ids &= token_matches
                
                # Early exit if no matches
                if not matching_ids:
                    break
            
            if matching_ids is None:
                matching_ids = set()
            
            # Preserve original order (by timestamp in the source data)
            matching_messages = [
                msg for msg in self.messages_list 
                if msg.id in matching_ids
            ]
        
        # Paginate
        total = len(matching_messages)
        start_idx = (page - 1) * page_size
        end_idx = start_idx + page_size
        page_results = matching_messages[start_idx:end_idx]
        
        elapsed_ms = (time.perf_counter() - start_time) * 1000
        
        return SearchResponse(
            query=query,
            total=total,
            page=page,
            page_size=page_size,
            results=page_results
        )


# Global search index
search_index = SearchIndex()


# =============================================================================
# Data Loading
# =============================================================================

async def fetch_all_messages() -> list[dict]:
    """Fetch all messages from the source API in a single request.
    
    The API supports large limit values, so we fetch everything at once.
    Includes retry logic for transient errors.
    """
    max_retries = 5
    
    async with httpx.AsyncClient(timeout=60.0) as client:
        for attempt in range(max_retries):
            try:
                # Fetch all messages in one request (API supports high limit values)
                response = await client.get(
                    MESSAGES_ENDPOINT,
                    params={"limit": 10000, "offset": 0}
                )
                response.raise_for_status()
                data = response.json()
                return data["items"]
            except httpx.HTTPStatusError as e:
                if 400 <= e.response.status_code < 500 and attempt < max_retries - 1:
                    wait_time = (2 ** attempt) * 0.5
                    print(f"API error {e.response.status_code}, retry {attempt + 1}/{max_retries}...")
                    await asyncio.sleep(wait_time)
                else:
                    raise
    
    return []


async def refresh_index():
    """Refresh the search index with fresh data from the source API."""
    try:
        messages = await fetch_all_messages()
        search_index.build(messages)
        print(f"Index refreshed: {len(messages)} messages, {len(search_index.inverted_index)} terms")
    except Exception as e:
        print(f"Error refreshing index: {e}")


# =============================================================================
# FastAPI Application
# =============================================================================

@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan handler - load data on startup."""
    
    async def initial_load_and_refresh():
        """Load initial data then start periodic refresh."""
        print("Loading initial data...")
        await refresh_index()
        print("Data loaded, starting periodic refresh...")
        while True:
            await asyncio.sleep(REFRESH_INTERVAL_SECONDS)
            await refresh_index()
    
    # Start background task (non-blocking so server starts immediately)
    refresh_task = asyncio.create_task(initial_load_and_refresh())
    
    yield
    
    # Cleanup
    refresh_task.cancel()
    try:
        await refresh_task
    except asyncio.CancelledError:
        pass


app = FastAPI(
    title="Search Engine API",
    description="A fast search service for messages",
    version="1.0.0",
    lifespan=lifespan
)

# Enable CORS for frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # In production, restrict to your frontend domain
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Response-Time"],
)


# =============================================================================
# API Endpoints
# =============================================================================

@app.get("/search", response_model=SearchResponse)
async def search(
    response: Response,
    q: str = Query(..., description="Search query", min_length=1),
    page: int = Query(1, ge=1, description="Page number"),
    page_size: int = Query(20, ge=1, le=100, description="Results per page")
):
    """
    Search for messages matching the query.
    
    - **q**: Search query (required). Searches in message text and user name.
    - **page**: Page number (default: 1)
    - **page_size**: Number of results per page (default: 20, max: 100)
    
    Returns matching messages with pagination info.
    """
    start_time = time.perf_counter()
    
    result = search_index.search(q, page=page, page_size=page_size)
    
    # Add timing header for performance monitoring
    elapsed_ms = (time.perf_counter() - start_time) * 1000
    response.headers["X-Response-Time"] = f"{elapsed_ms:.2f}ms"
    
    return result


@app.get("/health", response_model=HealthResponse)
async def health():
    """Health check endpoint showing index status."""
    return HealthResponse(
        status="healthy",
        messages_loaded=len(search_index.messages),
        index_terms=len(search_index.inverted_index)
    )


@app.get("/api")
async def api_info():
    """API info endpoint."""
    return {
        "name": "Search Engine API",
        "version": "1.0.0",
        "endpoints": {
            "/search": "Search for messages (GET with ?q=query)",
            "/health": "Health check and index status",
            "/docs": "Interactive API documentation"
        }
    }


# =============================================================================
# Static Frontend (served from /static directory if it exists)
# =============================================================================

# Path to static files (built Next.js frontend)
STATIC_DIR = Path(__file__).parent.parent / "static"

if STATIC_DIR.exists():
    # Serve static assets (JS, CSS, images)
    app.mount("/_next", StaticFiles(directory=STATIC_DIR / "_next"), name="next-assets")
    
    @app.get("/")
    async def serve_frontend():
        """Serve the frontend index page."""
        return FileResponse(STATIC_DIR / "index.html")
    
    @app.get("/{path:path}")
    async def serve_static(path: str):
        """Serve static files, fallback to index.html for SPA routing."""
        file_path = STATIC_DIR / path
        if file_path.exists() and file_path.is_file():
            return FileResponse(file_path)
        # Fallback to index.html for client-side routing
        return FileResponse(STATIC_DIR / "index.html")
