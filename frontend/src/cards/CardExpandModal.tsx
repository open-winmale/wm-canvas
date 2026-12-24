import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { CardDef, Placement } from '../types/domain';
import { CardRenderer } from './CardRenderer';
import { CardActionButtons } from './CardActionButtons';
import { useBodyScrollLock } from '../components/Modal';
import { isElementPickerActive } from '../agent/elementPickerBus';

interface Props {
  placement: Placement | null;
  card: CardDef | null;
  pageContext: Record<string, any>;
  onClose: () => void;
  onParamsChange: (cardId: string, nextParams: Record<string, any>) => void;
  onSetContext: (key: string, value: any) => void;
  onToggleLock?: (placementId: string) => void;
  onResetSize?: (placementId: string) => void;
  onCopyToPage?: (placementId: string) => void;
  onSaveAsTemplate?: (card: CardDef) => void;
  onRemoveRequest?: (placementId: string) => void;
}

export function CardExpandModal({
  placement,
  card,
  pageContext,
  onClose,
  onParamsChange,
  onSetContext,
  onToggleLock,
  onResetSize,
  onCopyToPage,
  onSaveAsTemplate,
  onRemoveRequest,
}: Props) {
  useBodyScrollLock(!!placement && !!card);
  useEffect(() => {
    if (!placement) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isElementPickerActive()) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [placement, onClose]);

  if (!placement || !card) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-6 overscroll-none"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      data-testid="expand-modal-backdrop"
    >
      <div
        data-testid="expand-modal"
        className="widget-dark-surface relative rounded-2xl shadow-2xl border border-white/10 overflow-hidden flex flex-col"
        style={{ width: 'min(1440px, 94vw)', height: '88vh' }}
      >
        <div className="relative h-10 flex-shrink-0 flex items-center px-4 bg-[#191919] border-b border-white/[0.06]">
          <span className="text-xs text-neutral-400 tracking-wide truncate pr-36">{card.name}</span>
          <CardActionButtons
            placement={placement}
            card={card}
            alwaysVisible
            isModal
            onToggleLock={onToggleLock}
            onResetSize={onResetSize}
            onCopyToPage={onCopyToPage}
            onSaveAsTemplate={onSaveAsTemplate}
            onRemoveRequest={onRemoveRequest}
            onCloseModal={onClose}
          />
        </div>
        <div className="flex-1 min-w-0 min-h-0">
          <CardRenderer
            inModal
            card={card}
            placement={placement}
            pageContext={pageContext}
            onParamsChange={(next) => onParamsChange(card.id, next)}
            onSetContext={onSetContext}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
