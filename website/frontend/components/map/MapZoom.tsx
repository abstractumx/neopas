"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { m } from "../../messages";

type Box = { x: number; y: number; width: number; height: number };
type View = { zoom: number; cx: number; cy: number };

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 12;
const STEP = 1.6;
const DRAG_THRESHOLD = 5; // px of movement before a press counts as a drag, not a click

/** Keep the zoom within limits and the visible window inside the full map. */
export function clampView(base: Box, view: View): View {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom));
  const halfW = base.width / zoom / 2;
  const halfH = base.height / zoom / 2;
  return {
    zoom,
    cx: Math.min(base.x + base.width - halfW, Math.max(base.x + halfW, view.cx)),
    cy: Math.min(base.y + base.height - halfH, Math.max(base.y + halfH, view.cy)),
  };
}

/** Zoom by `factor` keeping the map point (px, py) under the same spot on screen. */
export function zoomAt(base: Box, view: View, factor: number, px: number, py: number): View {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor));
  const k = view.zoom / zoom;
  return clampView(base, { zoom, cx: px + (view.cx - px) * k, cy: py + (view.cy - py) * k });
}

export function viewBoxOf(base: Box, view: View): Box {
  const width = base.width / view.zoom;
  const height = base.height / view.zoom;
  return { x: view.cx - width / 2, y: view.cy - height / 2, width, height };
}

/**
 * The map's <svg>, with zoom and pan. The land and the markers are rendered on the server and
 * passed in as children, so without JavaScript the map still shows and every marker is a link.
 * Zoom: the + and − buttons, double-click, pinch, or Ctrl/⌘ + scroll. Pan: drag.
 */
export function MapZoom({ base, label, children }: { base: Box; label: string; children: ReactNode }) {
  const start: View = { zoom: 1, cx: base.x + base.width / 2, cy: base.y + base.height / 2 };
  const [view, setView] = useState<View>(start);
  const svgRef = useRef<SVGSVGElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragged = useRef(false);
  const travelled = useRef(0);

  // Screen position -> map coordinates, for the view as it is now.
  const toMap = useCallback((v: View, clientX: number, clientY: number) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const box = viewBoxOf(base, v);
    return { x: box.x + ((clientX - rect.left) / rect.width) * box.width, y: box.y + ((clientY - rect.top) / rect.height) * box.height };
  }, [base]);

  // Wheel needs a non-passive listener to stop the browser's own page zoom on Ctrl/⌘ + scroll and pinch.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return; // plain scrolling keeps scrolling the page
      e.preventDefault();
      setView((v) => {
        const p = toMap(v, e.clientX, e.clientY);
        return zoomAt(base, v, Math.exp(-e.deltaY * 0.01), p.x, p.y);
      });
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [base, toMap]);

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (pointers.current.size === 0) {
      dragged.current = false;
      travelled.current = 0;
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const rect = svgRef.current!.getBoundingClientRect();
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    if (pointers.current.size === 2) {
      // pinch: scale by the change in distance between the two fingers, about their midpoint
      const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(prev.x - other.x, prev.y - other.y);
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      const midX = (e.clientX + other.x) / 2;
      const midY = (e.clientY + other.y) / 2;
      dragged.current = true;
      if (before > 0 && after > 0) {
        setView((v) => {
          const p = toMap(v, midX, midY);
          return zoomAt(base, v, after / before, p.x, p.y);
        });
      }
    } else {
      travelled.current += Math.hypot(dx, dy);
      if (!dragged.current && travelled.current > DRAG_THRESHOLD) {
        dragged.current = true;
        svgRef.current!.setPointerCapture(e.pointerId);
      }
      if (dragged.current) {
        setView((v) => {
          const box = viewBoxOf(base, v);
          return clampView(base, { zoom: v.zoom, cx: v.cx - (dx / rect.width) * box.width, cy: v.cy - (dy / rect.height) * box.height });
        });
      }
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };

  const onPointerEnd = (e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
  };

  // A drag that ends on a marker must not open that marker's page.
  const onClickCapture = (e: React.MouseEvent) => {
    if (dragged.current) {
      e.preventDefault();
      e.stopPropagation();
      dragged.current = false;
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as Element).closest("a")) return;
    setView((v) => {
      const p = toMap(v, e.clientX, e.clientY);
      return zoomAt(base, v, STEP, p.x, p.y);
    });
  };

  const step = (factor: number) => setView((v) => zoomAt(base, v, factor, v.cx, v.cy));
  const box = viewBoxOf(base, view);
  const zoomed = view.zoom > 1.001;

  return (
    <div className="map__frame">
      <svg
        ref={svgRef}
        className="map__svg"
        viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
        role="group"
        aria-label={label}
        data-zoomed={zoomed ? "true" : undefined}
        data-labels={view.zoom >= 4 ? "true" : undefined}
        style={{ "--zoom": view.zoom } as React.CSSProperties}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClickCapture={onClickCapture}
        onDoubleClick={onDoubleClick}
        onDragStart={(e) => e.preventDefault()}
      >
        {children}
      </svg>
      <div className="map__controls" role="group" aria-label={m.map.zoomControls}>
        <button type="button" className="map__control" onClick={() => step(STEP)} disabled={view.zoom >= MAX_ZOOM} aria-label={m.map.zoomIn} title={m.map.zoomIn}>+</button>
        <button type="button" className="map__control" onClick={() => step(1 / STEP)} disabled={!zoomed} aria-label={m.map.zoomOut} title={m.map.zoomOut}>−</button>
        <button type="button" className="map__control map__control--reset" onClick={() => setView(start)} disabled={!zoomed} aria-label={m.map.zoomReset} title={m.map.zoomReset}>⤢</button>
      </div>
      <p className="map__hint" aria-hidden="true">{m.map.zoomHint}</p>
    </div>
  );
}
