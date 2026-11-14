/**
 * Standalone shell for the score player.
 *
 * The UI lives in `../core` and is shared with the DSH plugin. This file
 * only provides what the plugin gets from its host: a React instance, a locale
 * dictionary and the asset locations.
 */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { bindReactRuntime } from '../core/runtime';
import { configureAssets, Player } from '../core/index';
import { DICTS } from '../core/i18n';

function resolveLocale(): { dictionary: Record<string, string>; tag: string } {
  const requested = new URLSearchParams(window.location.search).get('lang');
  if (requested === 'en') return { dictionary: DICTS.en, tag: 'en' };
  if (requested === 'zh') return { dictionary: DICTS.zh, tag: 'zh-CN' };
  return window.navigator.language.toLowerCase().startsWith('zh')
    ? { dictionary: DICTS.zh, tag: 'zh-CN' }
    : { dictionary: DICTS.en, tag: 'en' };
}

configureAssets(new URL('assets/', document.baseURI).href);

// The shared components create elements through this live binding.
bindReactRuntime(React);

const { dictionary, tag } = resolveLocale();
// index.html ships a static `lang="zh-CN"`; without this the English UI keeps a
// Chinese document language and screen readers pick the wrong voice.
document.documentElement.lang = tag;
const t = (key: string): string => dictionary[key] ?? key;

const container = document.getElementById('root');
if (!container) throw new Error('#root is missing');

createRoot(container).render(React.createElement(Player, { t }));
