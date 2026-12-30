import type { Metadata } from 'next';

const TITLE = 'La heatmap en calque — Chemins communs';
const DESCRIPTION = 'Affiche la heatmap communautaire en calque dans gpx.studio ou VisuGPX pour tracer tes parcours.';

export const metadata: Metadata = {
  title: 'La heatmap en calque',
  description: DESCRIPTION,
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: {
    title: TITLE,
    description: DESCRIPTION,
  },
};

export default function CalqueLayout({ children }: { children: React.ReactNode }) {
  return children;
}
