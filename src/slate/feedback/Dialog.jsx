import React, { useLayoutEffect, useRef } from 'react';

/**
 * Dialog — a centered modal for short forms (≤6 fields) and confirmations.
 * Floating layer: soft small shadow, scrim behind. Controlled via `open`.
 * Longer flows should escalate to a full page, never a scrolling modal.
 */
export function Dialog({ open, onClose, title, description, footer, children, className = '' }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    if (!open) return;
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog.showModal();
    dialog.querySelector('[data-initial-focus]')?.focus();
    return () => {
      dialog.close();
      trigger?.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={ref}
      className={`sds-dialog ${className}`}
      aria-label={typeof title === 'string' ? title : undefined}
      onCancel={(e) => { e.preventDefault(); onClose?.(); }}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const box = e.currentTarget.getBoundingClientRect();
        if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) onClose?.();
      }}
    >
        {(title || description) && (
          <div className="sds-dialog__header">
            {title && <h2 className="sds-dialog__title">{title}</h2>}
            {description && <p className="sds-dialog__desc">{description}</p>}
          </div>
        )}
        {children && <div className="sds-dialog__body">{children}</div>}
        {footer && <div className="sds-dialog__footer">{footer}</div>}
    </dialog>
  );
}
