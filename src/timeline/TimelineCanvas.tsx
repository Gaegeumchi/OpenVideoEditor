import { useEffect, useRef } from 'react';
import { useEditorStore } from '../store/editorStore';
import { clipDuration, clipEnd } from '../types';
import { InteractionController, trackAtLane } from './interactions';
import { HEADER_WIDTH, RULER_HEIGHT, TRACK_GAP, TRACK_HEIGHT, laneTop, totalLanesHeight } from './layout';
import { formatTime, pixelToTime, timeToPixel } from '../utils/time';

const COLORS = {
  bg: '#15171c',
  laneA: '#1b1e24',
  laneB: '#191c22',
  ruler: '#101216',
  rulerText: '#7b828f',
  tick: '#2c313a',
  videoClip: '#2f6ae0',
  videoClipSel: '#5b8bf0',
  audioClip: '#2aa77b',
  audioClipSel: '#43c79a',
  clipBorder: '#0d0f13',
  playhead: '#ff5252',
  snap: '#ffd166',
  text: '#eaecef',
};

export function TimelineCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controllerRef = useRef(new InteractionController());
  const sizeRef = useRef({ w: 0, h: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const w = parent.clientWidth;
      const h = parent.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      sizeRef.current = { w, h };
    };
    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const { w, h } = sizeRef.current;
      const s = useEditorStore.getState();
      const pps = s.basePps * s.zoom;
      const tracks = [...s.tracks].sort((a, b) => a.order - b.order);

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      // background
      ctx.fillStyle = COLORS.bg;
      ctx.fillRect(0, 0, w, h);

      // lanes
      for (let i = 0; i < tracks.length; i++) {
        const top = laneTop(i);
        ctx.fillStyle = i % 2 === 0 ? COLORS.laneA : COLORS.laneB;
        ctx.fillRect(HEADER_WIDTH, top, w - HEADER_WIDTH, TRACK_HEIGHT);
      }

      // clips
      for (const clip of s.clips) {
        const laneIndex = tracks.findIndex((t) => t.id === clip.trackId);
        if (laneIndex < 0) continue;
        const track = tracks[laneIndex];
        const x = HEADER_WIDTH + timeToPixel(clip.start, pps, s.scrollX);
        const width = Math.max(2, clipDuration(clip) * pps);
        const top = laneTop(laneIndex) + 4;
        const height = TRACK_HEIGHT - 8;
        if (x + width < HEADER_WIDTH || x > w) continue;

        const selected = s.selectedClipIds.includes(clip.id);
        const isVideo = track.kind === 'video';
        ctx.fillStyle = isVideo
          ? selected
            ? COLORS.videoClipSel
            : COLORS.videoClip
          : selected
            ? COLORS.audioClipSel
            : COLORS.audioClip;
        roundRect(ctx, Math.max(HEADER_WIDTH, x), top, x < HEADER_WIDTH ? width - (HEADER_WIDTH - x) : width, height, 4);
        ctx.fill();
        ctx.lineWidth = selected ? 2 : 1;
        ctx.strokeStyle = selected ? '#ffffff' : COLORS.clipBorder;
        ctx.stroke();

        // label
        const media = s.mediaItems.find((m) => m.id === clip.mediaId);
        ctx.save();
        ctx.beginPath();
        ctx.rect(Math.max(HEADER_WIDTH, x), top, width, height);
        ctx.clip();
        ctx.fillStyle = COLORS.text;
        ctx.font = '11px system-ui, sans-serif';
        ctx.textBaseline = 'top';
        // Name the embedded stream on audio clips, so the clips cut from a file
        // with several audio tracks are tellable apart at a glance.
        const stream =
          clip.audioTrackId !== undefined && (media?.audioTracks.length ?? 0) > 1
            ? media?.audioTracks.find((a) => a.id === clip.audioTrackId)
            : undefined;
        const label = stream ? `${media?.name} · ${stream.label}` : media?.name ?? 'clip';
        ctx.fillText(label, Math.max(HEADER_WIDTH, x) + 6, top + 5);
        ctx.restore();
      }

      // ruler
      ctx.fillStyle = COLORS.ruler;
      ctx.fillRect(HEADER_WIDTH, 0, w - HEADER_WIDTH, RULER_HEIGHT);
      drawRuler(ctx, w, pps, s.scrollX, s.fps);

      // snap guide
      const guide = controllerRef.current.snapGuide;
      if (guide != null) {
        const gx = HEADER_WIDTH + timeToPixel(guide, pps, s.scrollX);
        if (gx >= HEADER_WIDTH && gx <= w) {
          ctx.strokeStyle = COLORS.snap;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(gx, 0);
          ctx.lineTo(gx, totalLanesHeight(tracks.length));
          ctx.stroke();
        }
      }

      // playhead
      const px = HEADER_WIDTH + timeToPixel(s.playhead, pps, s.scrollX);
      if (px >= HEADER_WIDTH && px <= w) {
        ctx.strokeStyle = COLORS.playhead;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
        ctx.stroke();
        ctx.fillStyle = COLORS.playhead;
        ctx.beginPath();
        ctx.moveTo(px - 6, 0);
        ctx.lineTo(px + 6, 0);
        ctx.lineTo(px, 8);
        ctx.closePath();
        ctx.fill();
      }

      ctx.restore();
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  // pointer handlers
  const localPos = (e: React.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const { x, y } = localPos(e);
    canvasRef.current!.setPointerCapture(e.pointerId);
    controllerRef.current.pointerDown(x, y, e.shiftKey || e.ctrlKey);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const { x, y } = localPos(e);
    const c = controllerRef.current;
    if (c.isDragging()) c.pointerMove(x, y);
    else if (canvasRef.current) canvasRef.current.style.cursor = c.cursorFor(x, y);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    controllerRef.current.pointerUp();
    try {
      canvasRef.current!.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    const s = useEditorStore.getState();
    if (e.ctrlKey || e.metaKey) {
      const rect = canvasRef.current!.getBoundingClientRect();
      const mouseX = e.clientX - rect.left - HEADER_WIDTH;
      const pps = s.basePps * s.zoom;
      const timeAt = pixelToTime(mouseX, pps, s.scrollX);
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const newZoom = s.zoom * factor;
      s.setZoom(newZoom);
      const newPps = s.basePps * useEditorStore.getState().zoom;
      s.setScrollX(timeAt * newPps - mouseX);
    } else {
      s.setScrollX(s.scrollX + e.deltaX + e.deltaY);
    }
  };

  const onDragOver = (e: React.DragEvent) => {
    if (Array.from(e.dataTransfer.types).includes('application/x-media-id')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };
  const onDrop = (e: React.DragEvent) => {
    const mediaId = e.dataTransfer.getData('application/x-media-id');
    if (!mediaId) return;
    e.preventDefault();
    const rect = canvasRef.current!.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const s = useEditorStore.getState();
    const pps = s.basePps * s.zoom;
    const time = Math.max(0, pixelToTime(x - HEADER_WIDTH, pps, s.scrollX));
    const laneIndex = y < RULER_HEIGHT ? -1 : Math.floor((y - RULER_HEIGHT) / (TRACK_HEIGHT + TRACK_GAP));
    const track = trackAtLane(s.tracks, laneIndex);
    if (track) {
      s.addClipFromMedia(mediaId, track.id, time);
    } else {
      // choose a default track matching media kind
      const media = s.mediaItems.find((m) => m.id === mediaId);
      const want = media?.kind === 'audio' ? 'audio' : 'video';
      const fallback = [...s.tracks].sort((a, b) => a.order - b.order).find((t) => t.kind === want);
      if (fallback) s.addClipFromMedia(mediaId, fallback.id, time);
    }
  };

  return (
    <canvas
      ref={canvasRef}
      className="timeline-canvas"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onWheel={onWheel}
      onDragOver={onDragOver}
      onDrop={onDrop}
    />
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawRuler(ctx: CanvasRenderingContext2D, w: number, pps: number, scrollX: number, fps: number) {
  ctx.fillStyle = COLORS.rulerText;
  ctx.font = '10px system-ui, sans-serif';
  ctx.textBaseline = 'middle';

  // choose a tick interval that yields ~80px spacing
  const targetPx = 90;
  const rawSec = targetPx / pps;
  const niceSteps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  let step = niceSteps[niceSteps.length - 1];
  for (const s of niceSteps) {
    if (s >= rawSec) {
      step = s;
      break;
    }
  }
  const startTime = pixelToTime(0, pps, scrollX);
  const endTime = pixelToTime(w - HEADER_WIDTH, pps, scrollX);
  const first = Math.floor(startTime / step) * step;
  for (let t = first; t <= endTime; t += step) {
    if (t < 0) continue;
    const x = HEADER_WIDTH + timeToPixel(t, pps, scrollX);
    if (x < HEADER_WIDTH) continue;
    ctx.strokeStyle = COLORS.tick;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, RULER_HEIGHT - 6);
    ctx.lineTo(x, RULER_HEIGHT);
    ctx.stroke();
    ctx.fillStyle = COLORS.rulerText;
    ctx.fillText(formatTime(t, fps), x + 3, RULER_HEIGHT / 2);
  }
}

export { clipEnd };
