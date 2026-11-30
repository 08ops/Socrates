"""Sending files the page reads itself (books, exported notes) so nothing in between takes them for a download.

Edge, and download managers such as IDM, watch replies for files. A reply whose bytes start with %PDF can be
swapped for an empty "204 No Content" before the page sees it, whatever its Content-Type says. So these files
are sent with every byte XORed with KEY, labelled as plain text, and the page XORs them back
(frontend/src/lib/transport.ts). It's a disguise, not security: everything stays on this computer.
"""
from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

from fastapi.responses import Response, StreamingResponse

KEY = 0xA5
_TABLE = bytes(b ^ KEY for b in range(256))
CHUNK = 1 << 20  # 1 MB
MEDIA_TYPE = "text/plain; charset=x-user-defined"  # the usual label for binary data a page reads itself
HEADERS = {"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"}


def scramble(data: bytes) -> bytes:
    """XOR every byte with KEY (doing it twice gives the original back)."""
    return data.translate(_TABLE)


def file_response(path: Path) -> StreamingResponse:
    """A file on disk, scrambled as it's sent."""

    def chunks() -> Iterator[bytes]:
        with path.open("rb") as f:
            while block := f.read(CHUNK):
                yield scramble(block)

    return StreamingResponse(chunks(), media_type=MEDIA_TYPE, headers={**HEADERS, "Content-Length": str(path.stat().st_size)})


def bytes_response(data: bytes) -> Response:
    """Bytes made on the spot (an exported PDF or Word file), scrambled."""
    return Response(scramble(data), media_type=MEDIA_TYPE, headers=HEADERS)
