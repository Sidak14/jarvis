import { h } from "../ui/html";

const paths = {
  Board: "M3 19v-8h6v8zm6 0V5h6v14zm6 0v-6h6v6z",
  Days: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16m-12 5 3 3 5-5",
  Photos: "M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  Lifts: "M2 12h2m4 0h8m4 0h2M4 7h4v10H4zm12 0h4v10h-4z",
  Crew: "M15 21v-2a6 5 0 0 0-12 0v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M17 4a4 4 0 0 1 0 7m1 4q4 1 4 6",
};
export const tabs = Object.entries(paths).map(([name, path]) => h`<a href="#${name.toLowerCase()}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg><span>${name}</span></a>`);

// A small inline illustration so the shared challenge never needs dashboard assets.
export const dumbbell = h`<svg class="dumbbell" viewBox="0 0 200 158" aria-hidden="true">
<defs>
  <linearGradient id="metal" x2="0" y2="1"><stop stop-color="#595685"/><stop offset=".22" stop-color="#f5f4ff"/><stop offset=".48" stop-color="#afa8de"/><stop offset=".75" stop-color="#4e4985"/><stop offset="1" stop-color="#aca0eb"/></linearGradient>
  <linearGradient id="edge" x2="0" y2="1"><stop stop-color="#ebe6ff"/><stop offset=".14" stop-color="#aaa0ff"/><stop offset=".38" stop-color="#7862db"/><stop offset=".75" stop-color="#39268c"/><stop offset="1" stop-color="#171447"/></linearGradient>
  <linearGradient id="face" x2=".7" y2=".9"><stop stop-color="#c3b8ff"/><stop offset="1" stop-color="#4934ab"/></linearGradient>
  <g id="plate">
    <path d="M0-49H20A19 49 0 0 1 20 49H0A19 49 0 0 1 0-49" fill="url(#edge)"/>
    <ellipse cx="20" rx="19" ry="49" fill="url(#face)" stroke="#dfd4ff" stroke-opacity=".55"/>
  </g>
</defs>
<g transform="translate(98 80) rotate(-30) skewX(9)">
  <use href="#plate" transform="translate(-83) scale(.78)"/><use href="#plate" x="-64"/>
  <rect x="-47" y="-10" width="99" height="20" fill="url(#metal)"/>
  <path d="M-23 0h48" stroke="#21194c" stroke-opacity=".38" stroke-width="19" stroke-dasharray="1 3"/>
  <use href="#plate" x="30"/><use href="#plate" transform="translate(57) scale(.78)"/>
  <ellipse cx="73" rx="11" ry="29" fill="#34256e"/>
  <path d="M73-12H84V12H73A5 12 0 0 1 73-12" fill="url(#metal)"/><ellipse cx="84" rx="5" ry="12" fill="#d7ceff"/>
</g></svg>`;
