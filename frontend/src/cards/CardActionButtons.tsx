import React, { useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Copy,
  Expand,
  Lock,
  MoreHorizontal,
  RefreshCw,
  Scaling,
  SquareMousePointer,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { MenuItem, PopoverMenu } from '../components/PopoverMenu';
import { beginElementPicker, subscribeElementPickerActive } from '../agent/elementPickerBus';
import { useToast } from '../components/Toast';
import type { CardDef, Placement } from '../types/domain';

interface Props {
  placement: Placement;
  card: CardDef;
  alwaysVisible?: boolean;
  isModal?: boolean;
  onExpand?: () => void;
  onToggleLock?: (placementId: string) => void;
  onResetSize?: (placementId: string) => void;
  onCopyToPage?: (placementId: string) => void;
  onSaveAsTemplate?: (card: CardDef) => void;
  onRemoveRequest?: (placementId: string) => void;
  onCloseModal?: () => void;
}

export function CardActionButtons({
  placement,
  card,
  alwaysVisible = false,
  isModal = false,
  onExpand,
  onToggleLock,
  onResetSize,
  onCopyToPage,
  onSaveAsTemplate,
  onRemoveRequest,
  onCloseModal,
}: Props) {
  const { toast } = useToast();
  const hasQueryData = Object.values(card.bindings || {}).some((b: any) => b && b.type === 'query');
  const [menuOpen, setMenuOpen] = useState(false);
  const [pickerActive, setPickerActive] = useState(false);
  useEffect(() => subscribeElementPickerActive(setPickerActive), []);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);

  const openMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (moreBtnRef.current) setAnchor(moreBtnRef.current.getBoundingClientRect());
    setMenuOpen((v) => !v);
  };

  return (
    <>
      {isModal ? (
        <div
          data-no-drag
          className="absolute right-2.5 top-1/2 -translate-y-1/2 z-20 flex items-center gap-1"
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            data-no-drag
            data-testid="expand-modal-pick-element"
            aria-label="选择元素标注"
            title="选择元素标注（加入 AI 输入框）"
            onClick={(e) => {
              e.stopPropagation();
              beginElementPicker({ fromModal: true, mode: 'element', onCommitted: () => onCloseModal?.() });
            }}
            className={`h-7 w-7 rounded-lg flex items-center justify-center cursor-pointer ${pickerActive ? 'bg-blue-500/25 text-blue-200 ring-1 ring-blue-400/50' : 'text-neutral-200 hover:text-white hover:bg-white/10'}`}
          >
            <SquareMousePointer size={15} strokeWidth={2.2} />
          </button>
          <button
            ref={moreBtnRef}
            type="button"
            data-popover-ignore
            data-testid="card-more-btn"
            aria-label="更多卡片操作"
            title="更多操作"
            onClick={openMenu}
            className="h-7 w-7 rounded-lg text-neutral-200 hover:text-white hover:bg-white/10 flex items-center justify-center cursor-pointer"
          >
            <MoreHorizontal size={16} strokeWidth={2.2} />
          </button>
          <button
            type="button"
            data-no-drag
            data-testid="expand-modal-close"
            aria-label="关闭放大视图"
            title="关闭 (Esc)"
            onClick={(e) => { e.stopPropagation(); onCloseModal?.(); }}
            className="h-7 w-7 rounded-lg text-neutral-200 hover:text-white hover:bg-white/10 flex items-center justify-center cursor-pointer"
          >
            <X size={15} strokeWidth={2.2} />
          </button>
        </div>
      ) : (
        <div
          data-no-drag
          className={`absolute right-3 top-3 z-20 flex items-center gap-2.5 ${
            alwaysVisible || menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
          } transition-opacity duration-150`}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {onExpand && (
            <button
              type="button"
              data-testid="card-expand-btn"
              aria-label="放大组件"
              title="放大组件"
              onClick={(e) => { e.stopPropagation(); onExpand(); }}
              className="h-9 w-9 rounded-xl bg-white text-neutral-900 shadow-[0_4px_16px_rgba(0,0,0,0.35)] flex items-center justify-center hover:bg-neutral-100 cursor-pointer"
            >
              <Expand size={17} strokeWidth={2.2} />
            </button>
          )}
          <button
            ref={moreBtnRef}
            type="button"
            data-popover-ignore
            data-testid="card-more-btn"
            aria-label="更多卡片操作"
            title="更多操作"
            onClick={openMenu}
            className="h-9 w-9 rounded-xl bg-white text-neutral-900 shadow-[0_4px_16px_rgba(0,0,0,0.35)] flex items-center justify-center hover:bg-neutral-100 cursor-pointer"
          >
            <MoreHorizontal size={18} strokeWidth={2.4} />
          </button>
        </div>
      )}

      <PopoverMenu open={menuOpen} onClose={() => setMenuOpen(false)} anchorRect={anchor} width={212}>
        {hasQueryData && (
          <MenuItem onClick={() => {
            setMenuOpen(false);
            toast(`正在刷新「${card.name}」数据…`, { type: 'info' });
            window.dispatchEvent(new CustomEvent('wm:refresh-card', { detail: { cardId: card.id, fromModal: !!isModal } }));
          }}>
            <RefreshCw size={14} /> 刷新当前卡片数据
          </MenuItem>
        )}
        {hasQueryData && (onCopyToPage || onSaveAsTemplate) && (
          <div className="my-1 border-t border-neutral-100" />
        )}
        {onCopyToPage && (
          <MenuItem onClick={() => { setMenuOpen(false); onCopyToPage(placement.id); }}>
            <Copy size={14} /> 复制到其他看板…
          </MenuItem>
        )}
        {onSaveAsTemplate && (
          <MenuItem onClick={() => { setMenuOpen(false); onSaveAsTemplate(card); }}>
            <BookmarkPlus size={14} /> 另存为模板
          </MenuItem>
        )}
        {(onCopyToPage || onSaveAsTemplate) && (onToggleLock || onResetSize) && (
          <div className="my-1 border-t border-neutral-100" />
        )}
        {onToggleLock && (
          <MenuItem onClick={() => { setMenuOpen(false); onToggleLock(placement.id); }}>
            {placement.locked ? <Unlock size={14} /> : <Lock size={14} />}
            {placement.locked ? '解锁位置' : '锁定位置'}
          </MenuItem>
        )}
        {onResetSize && (
          <MenuItem onClick={() => { setMenuOpen(false); onResetSize(placement.id); }}>
            <Scaling size={14} /> 恢复默认大小
          </MenuItem>
        )}
        {onRemoveRequest && (
          <>
            <div className="my-1 border-t border-neutral-100" />
            <MenuItem danger onClick={() => { setMenuOpen(false); onRemoveRequest(placement.id); }}>
              <Trash2 size={14} /> 移除卡片
            </MenuItem>
          </>
        )}
      </PopoverMenu>
    </>
  );
}
