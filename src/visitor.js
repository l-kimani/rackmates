// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// What a request says about where it came from: address, rough location, browser and device.
// The Worker works this out and passes it to the Hub in one header.
const HEADER = 'x-visitor';

const clip = (value) => (typeof value === 'string' && value ? value.slice(0, 100) : null);

/** Cloudflare works the location out from the address, so it is the network's area and never a street. */
export function visitorOf(request) {
  const { country, region, city, timezone, asOrganization } = request.cf ?? {};
  const language = (request.headers.get('Accept-Language') ?? '').match(/^\s*([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)/);
  return {
    ip: clip(request.headers.get('CF-Connecting-IP')),
    country: clip(country), region: clip(region), city: clip(city), timezone: clip(timezone), network: clip(asOrganization),
    language: clip(language?.[1]),
    ...describeAgent(request.headers.get('User-Agent') ?? ''),
  };
}

/**
 * The connection to count for limits. One home or server is given a whole block of IPv6 addresses (a /64) and could use a
 * new one for every try, so those count as one.
 */
export function networkOf(address) {
  if (!address) return 'local';
  if (!address.includes(':') || address.includes('.')) return address;
  const [start, end] = address.toLowerCase().split('::');
  const parts = start ? start.split(':') : [];
  if (end !== undefined) {
    const rest = end ? end.split(':') : [];
    while (parts.length + rest.length < 8) parts.push('0');
    parts.push(...rest);
  }
  return `${parts.slice(0, 4).map((p) => p.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** Always call this before handing a request to the Hub: it replaces anything the browser put there. */
export const setVisitor = (headers, visitor) => headers.set(HEADER, encodeURIComponent(JSON.stringify(visitor)));
export const visitorFrom = (request) => JSON.parse(decodeURIComponent(request.headers.get(HEADER)));

// The order matters: most browsers also claim to be Chrome or Safari.
const BROWSERS = [
  ['Edge', /\bEdg(?:e|A|iOS)?\/(\d+)/],
  ['Opera', /\b(?:OPR|Opera|OPT)\/(\d+)/],
  ['Samsung Internet', /\bSamsungBrowser\/(\d+)/],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+)/],
  ['Chrome', /\b(?:Headless)?(?:Chrome|CriOS)\/(\d+)/],
  ['Safari', /\bVersion\/(\d+)\S* (?:Mobile\/\S+ )?Safari\//],
];
const SYSTEMS = [
  ['iOS', /\biPhone|\biPod/], ['iPadOS', /\biPad/], ['Android', /\bAndroid/], ['Windows', /\bWindows/],
  ['ChromeOS', /\bCrOS/], ['macOS', /\bMac OS X/], ['Linux', /\bLinux/],
];

/** The browser, system and kind of device named in a User-Agent. New iPads say they are Macs, so they count as computers. */
export function describeAgent(agent) {
  const found = BROWSERS.map(([name, pattern]) => [name, agent.match(pattern)]).find(([, match]) => match);
  const system = SYSTEMS.find(([, pattern]) => pattern.test(agent))?.[0] ?? null;
  // Sites added to an iPhone's Home Screen leave the browser's name out, and so do browsers inside other apps
  const unnamed = /AppleWebKit/.test(agent) && ['iOS', 'iPadOS'].includes(system) ? 'Home Screen or in-app' : null;
  const tablet = system === 'iPadOS' || /\bTablet\b/.test(agent) || (system === 'Android' && !/\bMobile\b/.test(agent));
  const phone = system === 'iOS' || system === 'Android' || /\bMobi/.test(agent);
  return {
    browser: found?.[0] ?? unnamed, version: found?.[1][1] ?? null, system,
    kind: tablet ? 'tablet' : phone ? 'phone' : system ? 'computer' : null,
  };
}
