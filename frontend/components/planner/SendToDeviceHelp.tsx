'use client';

export interface SendToDeviceHelpProps {
  /** Downloads the GPX file of the route on screen. */
  onDownload: () => void;
  onClose: () => void;
  /** Where the focus goes on closing when the opening button is gone (see `useModalFocus`). */
  returnFocusTo?: () => HTMLElement | null;
}

/** « Put the route on my watch or GPS »: short steps per brand. */
export default function SendToDeviceHelp(_props: SendToDeviceHelpProps) {
  return null;
}
