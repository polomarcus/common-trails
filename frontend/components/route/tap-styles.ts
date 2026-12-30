import type { CSSProperties } from 'react';

/** Buttons and links sized for a thumb (44 px). 16 px fields: below, iOS zooms in. */
const tap: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
  minHeight: 44, padding: '6px 10px', borderRadius: 10, fontSize: 14, fontWeight: 700,
  cursor: 'pointer', textDecoration: 'none', border: '1.5px solid #1a4731', fontFamily: 'inherit',
};
export const tapPrimary: CSSProperties = { ...tap, background: '#1a4731', color: '#fff' };
export const tapSecondary: CSSProperties = { ...tap, background: '#fff', color: '#1a4731' };
export const tapQuiet: CSSProperties = { ...tap, background: '#fff', color: '#444', borderColor: '#ccc' };
export const tapDanger: CSSProperties = { ...tap, background: '#fff', color: '#b42318', borderColor: '#e0a39d' };
export const field: CSSProperties = {
  minHeight: 44, padding: '6px 12px', border: '1.5px solid #ccc', borderRadius: 10,
  fontSize: 16, fontFamily: 'inherit', background: '#fff', color: '#1a1a1a', minWidth: 0,
};
/** Safari ignores the height of a native list: ours is drawn, arrow included. */
export const select: CSSProperties = {
  ...field, appearance: 'none', WebkitAppearance: 'none', paddingRight: 30, textOverflow: 'ellipsis',
  background: `#fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8'%3E%3Cpath d='M1 1l5 5 5-5' fill='none' stroke='%23444' stroke-width='2'/%3E%3C/svg%3E") no-repeat right 10px center`,
};
