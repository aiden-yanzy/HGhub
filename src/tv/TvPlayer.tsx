import { useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import { pluginCommand, releaseMedia, type PreparedMedia } from "../plugins/client";
import { formatTime } from "./TvUi";

interface Props {
  media: PreparedMedia;
  title: string;
  episodeLabel?: string;
  onExit: () => void;
  onEnded?: () => void;
  onError?: (message: string) => void;
}

/** Full-screen 10-foot player. D-pad: OK play/pause, Left/Right seek 10s. */
export default function TvPlayer({ media, title, episodeLabel, onExit, onEnded, onError }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(media.playback?.durationSec || 0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [showTip, setShowTip] = useState(true);
  const recovery = useRef(0);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let disposed = false;
    setLoading(true); setError(""); setPlaying(false); setTime(0);
    const cleanup = () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      try { video.pause(); } catch { /* noop */ }
      video.removeAttribute("src");
      try { video.load(); } catch { /* noop */ }
    };
    const fail = (message: string) => {
      if (disposed) return;
      setError(message); setLoading(false); onError?.(message);
    };
    const onLoaded = () => { if (!disposed) { setLoading(false); setPlaying(true); setShowTip(false); } };
    video.addEventListener("playing", onLoaded);
    video.addEventListener("loadedmetadata", () => { if (!disposed) { setDuration(video.duration || media.playback?.durationSec || 0); } });
    video.addEventListener("timeupdate", () => { if (!disposed) setTime(video.currentTime || 0); });
    video.addEventListener("waiting", () => { if (!disposed) setLoading(true); });
    video.addEventListener("canplay", () => { if (!disposed) setLoading(false); });
    video.addEventListener("pause", () => { if (!disposed) setPlaying(false); });
    video.addEventListener("play", () => { if (!disposed) setPlaying(true); });
    const ended = () => { if (!disposed) { setPlaying(false); onEnded?.(); } };
    video.addEventListener("ended", ended);
    video.addEventListener("error", () => fail("视频解码或网络异常"));

    if (media.format === "hls" || /\.m3u8(\?|$)/i.test(media.url) || media.format === undefined) {
      if (Hls.isSupported()) {
        const hls = new Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30 });
        hlsRef.current = hls;
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && recovery.current < 2) {
            recovery.current += 1;
            try { hls.recoverMediaError(); return; } catch { /* fall through */ }
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && recovery.current < 1) {
            recovery.current += 1;
            try { hls.startLoad(); return; } catch { /* fall through */ }
          }
          fail(data.type === Hls.ErrorTypes.NETWORK_ERROR ? "片源网络连接失败" : "当前片源无法播放");
        });
        hls.loadSource(media.url);
        hls.attachMedia(video);
      } else {
        video.src = media.url;
      }
    } else {
      video.src = media.url;
    }
    const start = () => {
      try {
        const p = video.play();
        if (p && typeof p.catch === "function") p.catch(() => { if (!disposed) { setLoading(false); setPlaying(false); } });
      } catch { /* autoplay rejection */ }
    };
    const t = window.setTimeout(start, 80);

    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const code = event.keyCode;
      const key = event.key;
      if (key === "Enter" || code === 13 || code === 23 || code === 66) {
        event.preventDefault();
        if (video.paused) void video.play().catch(() => {});
        else video.pause();
        setShowTip(true);
        return;
      }
      if (key === "ArrowLeft" || key === "ArrowRight" || code === 21 || code === 22 || code === 37 || code === 39) {
        event.preventDefault();
        const delta = (key === "ArrowLeft" || code === 21 || code === 37) ? -10 : 10;
        try { video.currentTime = Math.max(0, Math.min(video.duration || 1e9, video.currentTime + delta)); } catch { /* noop */ }
        setShowTip(true);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      disposed = true;
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey, true);
      video.removeEventListener("playing", onLoaded);
      video.removeEventListener("ended", ended);
      cleanup();
      releaseMedia(media.sessionId);
    };
  }, [media.sessionId, media.version, media.url, media.format]);

  const progress = duration > 0 ? Math.max(0, Math.min(100, (time / duration) * 100)) : 0;
  return (
    <div className="tv-player">
      <video ref={videoRef} className="tv-player-video" playsInline autoPlay />
      <div className="tv-player-top">
        <div className="tv-player-title">{title}</div>
        {episodeLabel && <div className="tv-player-episode">{episodeLabel}</div>}
      </div>
      {loading && !error && <div className="tv-player-loading"><div className="tv-spinner" /><span>正在准备播放…</span></div>}
      {error && (
        <div className="tv-player-error">
          <div className="tv-player-error-title">无法播放</div>
          <div className="tv-player-error-msg">{error}</div>
          <div className="tv-player-error-tip">按返回键返回选集，或换一个片源再试</div>
        </div>
      )}
      <div className="tv-player-bottom">
        <div className="tv-player-progress"><div className="tv-player-progress-bar" style={{ width: `${progress}%` }} /></div>
        <div className="tv-player-times"><span>{formatTime(time)}</span><span>{duration > 0 ? formatTime(duration) : "--:--"}</span></div>
        <div className="tv-player-row">
          <div className="tv-player-status">
            <span className={`tv-player-state${playing ? " tv-player-state-playing" : ""}`}>{playing ? "播放中" : "已暂停"}</span>
            {showTip && <span className="tv-player-hint">OK 播放 / 暂停　　← → 快退 / 快进 10 秒　　返回键退出</span>}
            {!showTip && <span className="tv-player-hint">OK 播放 / 暂停　　← → 快退 / 快进 10 秒</span>}
          </div>
          <div className="tv-player-brand">HGhub <span>TV</span></div>
        </div>
      </div>
    </div>
  );
}
