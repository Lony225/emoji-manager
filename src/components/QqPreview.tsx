import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatBytes } from '../core/images';
import type { QqShown } from '../core/qqView';
import { platform } from '../platform';
import { Icon, Spinner } from '../ui/icons';
import { ownedNote, pictureTime } from '../ui/qq';
import { useQqPicture } from '../ui/qqReader';

/** 小图最多放大几倍：表情常常只有一两百像素，原样摆在这么大的地方看不清 */
const MAX_SCALE = 2;
/** 大图四周留出的空：左右是翻页按钮 */
const SIDE = 60;
const EDGE = 14;

interface Size {
  width: number;
  height: number;
}

interface BigProps {
  picture: QqShown;
  room: Size;
  current: boolean;
  /** 正按原始大小看；值是刚才点在图的哪里（0 到 1），放大后让它在中间 */
  zoom: { x: number; y: number } | null;
  onZoom: (at: { x: number; y: number } | null) => void;
  refreshed: number;
}

/** 一张大图。前后各一张也先放着（看不见），翻过去就不用等 */
function Big({ picture, room, current, zoom, onZoom, refreshed }: BigProps) {
  const { thumb, read } = useQqPicture(picture.id, refreshed);
  const [real, setReal] = useState<Size | null>(null);
  const [broken, setBroken] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const size = real ?? read;
  const fit = size ? Math.min(room.width / size.width, room.height / size.height, MAX_SCALE) : 0;
  const scale = zoom ? 1 : fit;

  useLayoutEffect(() => {
    const stage = ref.current?.parentElement;
    if (!stage || !zoom || !size) return;
    stage.scrollLeft = zoom.x * size.width - stage.clientWidth / 2;
    stage.scrollTop = zoom.y * size.height - stage.clientHeight / 2;
  }, [zoom, size]);

  if (broken || read === null) {
    return (
      <div className="qq-big" hidden={!current}>
        打不开
      </div>
    );
  }
  return (
    <div ref={ref} className="qq-big" hidden={!current} style={size ? { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) } : undefined}>
      {!real && (thumb && size ? <img src={thumb} alt="" draggable={false} /> : <Spinner size={22} />)}
      <img
        className={`full${real ? '' : ' loading'}${fit < 1 ? ' zoomable' : ''}`}
        src={platform.qqPictureUrl(picture.id)}
        alt=""
        draggable={false}
        title={fit < 1 ? (zoom ? '点一下缩回来' : '点一下看原始大小') : undefined}
        onLoad={(e) => setReal({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
        onError={() => setBroken(true)}
        onClick={(e) => {
          if (fit >= 1) return;
          const r = e.currentTarget.getBoundingClientRect();
          onZoom(zoom ? null : { x: (e.clientX - r.x) / r.width, y: (e.clientY - r.y) / r.height });
        }}
      />
    </div>
  );
}

interface Props {
  pictures: QqShown[];
  at: number;
  selected: boolean;
  /** 资料库里已经有的图：内容的哈希 → 在哪个分类 */
  owned: ReadonlyMap<string, string>;
  refreshed: number;
  onMove: (step: number) => void;
  onToggle: () => void;
  onClose: () => void;
}

/** 大图预览：盖在图片网格上面，底下“放到哪、添加”那一栏还在。键盘由 QqDialog 统一管 */
export function QqPreview({ pictures, at, selected, owned, refreshed, onMove, onToggle, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Size>({ width: 0, height: 0 });
  /** 记着是哪张放大了：翻到别的图就回到正常大小 */
  const [zoom, setZoom] = useState<{ key: string; x: number; y: number } | null>(null);
  const picture = pictures[at];
  const zoomed = zoom?.key === picture.key ? zoom : null;
  const { read } = useQqPicture(picture.id, refreshed);

  useLayoutEffect(() => {
    const el = stageRef.current!;
    const measure = () => setRoom({ width: Math.max(1, el.offsetWidth - SIDE * 2), height: Math.max(1, el.offsetHeight - EDGE * 2) });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => ref.current!.focus(), []);

  const have = ownedNote(picture, owned);
  const about = [pictureTime(picture.time)];
  if (read) about.push(`${read.width} × ${read.height}`);
  about.push(formatBytes(picture.size));
  if (read && read.frames > 1) about.push(`动图，${read.frames} 帧`);
  const notes: string[] = [];
  if (have) notes.push(have);
  if ((picture.copies ?? 0) > 1) notes.push(`画面一样的有 ${picture.copies} 张，这张最清楚`);
  if (picture.reduced) notes.push('本机只有 QQ 压过的小图，在 QQ 里点开看一次再回来刷新，就是原图');

  return (
    <div ref={ref} className="qq-preview" role="group" aria-label="大图" tabIndex={-1}>
      <div className="qq-screen">
        <div
          ref={stageRef}
          className={`qq-stage${zoomed ? ' zoomed' : ''}`}
          // 双击放大镜打开的，第二下会落到这里，不算
          onClick={(e) => e.target === e.currentTarget && e.detail < 2 && onClose()}
        >
          {pictures.slice(Math.max(0, at - 1), at + 2).map((p) => (
            <Big key={p.id} picture={p} room={room} current={p === picture} zoom={p === picture ? zoomed : null} onZoom={(z) => setZoom(z && { key: p.key, ...z })} refreshed={refreshed} />
          ))}
        </div>
        <button type="button" className="btn sm qq-back" onClick={onClose}>
          <Icon name="arrowLeft" size={14} /> 返回
        </button>
        {at > 0 && (
          <button type="button" className="btn icon-only qq-turn prev" onClick={() => onMove(-1)} aria-label="上一张" title="上一张（←）">
            <Icon name="arrowLeft" />
          </button>
        )}
        {at < pictures.length - 1 && (
          <button type="button" className="btn icon-only qq-turn next" onClick={() => onMove(1)} aria-label="下一张" title="下一张（→）">
            <Icon name="arrowRight" />
          </button>
        )}
      </div>
      <div className="qq-about">
        <b className="num">
          {at + 1} / {pictures.length}
        </b>
        <span className="facts">
          {about.join('　')}
          {notes.map((n) => (
            <span key={n} className="hint">
              {n}
            </span>
          ))}
        </span>
        <button type="button" className={`btn sm${selected ? ' primary' : ''}`} aria-pressed={selected} onClick={onToggle}>
          {selected && <Icon name="check" size={13} strokeWidth={3} />} {selected ? '已选中' : '选中'}
        </button>
      </div>
    </div>
  );
}
