const paths={
  portal:'m12 3-9 5.5 9 5.5 9-5.5L12 3ZM3 12.5 12 18l9-5.5M3 16.5l9 5.5 9-5.5',
  map:'M5 8v8m0-1 2.5-3.5A5 5 0 0 1 11.6 9H16M4 2h2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM4 16h2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2ZM18 6h2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z',
  decision:'m12 3 8 9-8 9-8-9 8-9Z', proposal:'M6 6H5a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-1M9 2h8l5 5v8a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3Zm8 0v5h5M10 9h6m-6 3h8m-8 3h4',
  meeting:'M5 6h14v14H5zM5 10h14M9 4v4m6-4v4', action:'m5 12 4 4L19 6',
  milestone:'M6 21V4h12l-3 4 3 4H6', document:'M6 3h8l4 4v14H6Zm8 0v5h4M9 12h6m-6 4h6',
  person:'M8 8a4 4 0 1 0 8 0 4 4 0 0 0-8 0Zm-3 12a7 7 0 0 1 14 0',
  initiative:'M12 4 3 9l9 5 9-5-9-5Zm-9 9 9 5 9-5M3 17l9 5 9-5',
  inbox:'M4 5h16l2 10v4H2v-4L4 5Zm-2 10h6l2 2h4l2-2h6',
  history:'M3 12a9 9 0 1 1 3 7M3 7v5h5m4-5v5l3 2',
  settings:'M4 7h16M4 17h16M8 4v6m8 4v6', search:'M4 10a6 6 0 1 1 12 0 6 6 0 0 1-12 0Zm11 5 5 5',
  plus:'M5 12h14m-7-7v14', minus:'M5 12h14', close:'m6 6 12 12M18 6 6 18',
  fit:'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5', filter:'M4 6h16M7 12h10m-7 6h4',
  focus:'M12 3v4m0 10v4M3 12h4m10 0h4m-9-4a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  link:'M10 13a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-2 2m3 5a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l2-2',
  edit:'m5 15 10-10 4 4-10 10H5v-4Zm8-8 4 4', shield:'M12 3 5 6v6c0 4.2 2.9 7.4 7 9 4.1-1.6 7-4.8 7-9V6l-7-3Z', chevron:'m9 6 6 6-6 6', swap:'M5 8h14m-4-4 4 4-4 4M19 16H5m4-4-4 4 4 4',
} as const;
export type Icon=keyof typeof paths;
export function icon(name:Icon) {
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  svg.setAttribute('class','icon');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('focusable','false');
  const path=document.createElementNS(ns,'path');
  path.setAttribute('d',paths[name]);svg.append(path);
  return svg;
}
export const recordIcons:Record<string,Icon>={Portal:'portal',Decision:'decision',Proposal:'proposal',Action:'action',
  Meeting:'meeting',Milestone:'milestone',Document:'document',Initiative:'initiative',Stakeholder:'person'};
