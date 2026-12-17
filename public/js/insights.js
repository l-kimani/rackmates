// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// /admin/insights: whether players come back, when and how they play, and who they are. src/insights.js does the counting.
import { KINDS, countryName, figures, lasted, screenTime, shares, sum, table } from './admin-parts.js';
import { dayName } from './daily-chart.js';
import { h, plural } from './dom.js';
import { AGES, GENDERS, PAGES, clockFor } from '../shared/options.js';

const PERIODS = { 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days' };
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const SPREAD = { 0: 'Under 15 minutes', 900: '15 minutes to an hour', 3600: '1 to 5 hours', 18000: 'Over 5 hours' };

const languages = new Intl.DisplayNames(undefined, { type: 'language', fallback: 'code' });
const languageName = (code) => { try { return languages.of(code); } catch { return code; } };
const source = (name) => ({ invite: 'A friend’s game link', direct: 'Typed it in, or unknown' }[name] ?? name);
const cityName = (name) => { const [city, country] = name.split('|'); return country ? `${city}, ${countryName(country)}` : city; };

/** `change(days)` loads the page again for another period. */
export function insightsPage(page, change) {
  const { kept, steps, visits, screen, games, using, people } = page;
  const period = h('select', { 'aria-label': 'Period', onchange: () => change(Number(period.value)) },
    Object.entries(PERIODS).map(([value, text]) => h('option', { value, selected: Number(value) === page.days }, text)));
  const back = ({ after, n, of }) => [of ? `${Math.round((n / of) * 100)}%` : '–',
    `${after === 1 ? 'came back after a day' : `still here after ${after} days`}${of ? ` (${n} of ${of})` : ', too soon to say'}`];
  const part = (title, list, say, value) => shares(title, list, say, value);
  const share = (n) => `${n}${using.players ? ` (${Math.round((n / using.players) * 100)}%)` : ''}`;
  return [
    h('section.card',
      h('div.row', h('h1', 'Insights'), h('span.grow'), h('div.find', period)),
      figures([...kept.map(back),
        [visits.middle === null ? '–' : lasted(visits.middle), 'a typical visit'],
        [visits.players ? (visits.n / visits.players).toFixed(1) : '–', 'visits per player'],
        [screen.players ? screenTime(screen.total / screen.players) : '–', 'on screen per player'],
        [visits.players, 'players visited'], [games.kinds.reduce((n, k) => n + k.n, 0), 'games started']]),
      h('p.muted', 'Coming back is counted for everyone who joined since tracking began, whatever the period.',
        page.trackedSince > page.since && ` Visits have been recorded since ${dayName(page.trackedSince)}.`)),
    h('section.card', h('h2', 'New players’ first steps'), h('p.muted', 'How far the players who joined in this period have got.'),
      h('div.shares', part('', [['Joined', steps.joined], ['Started a game', steps.started], ['Finished a game', steps.finished],
        ['Finished three games', steps.three], ['Added a favourite', steps.starred]].map(([name, n]) => ({ name, n })), undefined,
      (n) => (steps.joined ? `${n} (${Math.round((n / steps.joined) * 100)}%)` : n)))),
    h('section.card', h('h2', 'When people play'), weekChart(page.week)),
    h('section.card', h('h2', 'Screen time'),
      h('div.shares', part('By page', screen.pages, (p) => PAGES[p] ?? p, screenTime),
        part('Players by time on screen', screen.players ? screen.spread.map(({ from, n }) => ({ name: from, n })) : [], (from) => SPREAD[from])),
      screen.total > sum(screen.pages.map((p) => p.n)) && h('p.muted', 'Pages add up to less than the total where time was counted before pages were.')),
    h('section.card', h('h2', 'How people play'),
      h('div.shares',
        part('Games started', games.kinds, (k) => KINDS[k] ?? k),
        part('Clocks', games.paces, (p) => clockFor(p)?.label ?? p),
        part('Players who have used', [['Games with friends', using.private], ['Random games', using.random], ['Computer games', using.computer],
          ['Favourites', using.favourites], ['Their own avatar', using.avatar], ['Turn alerts', using.alerts]].map(([name, n]) => ({ name, n })), undefined, share)),
      games.kinds.length > 0 && table('Games by kind', [['Games'], ['Started', 'num'], ['Finished', 'num'], ['Average length', 'num']],
        games.kinds.map((k) => h('tr', h('th', { scope: 'row' }, KINDS[k.name] ?? k.name), h('td.num', k.n), h('td.num', k.finished), h('td.num', k.lasted ? lasted(k.lasted) : '–')))),
      h('p.muted', 'Average length leaves out games with a day for each turn. Favourites, avatars and alerts are counted for all time.')),
    h('section.card', h('h2', 'Who they are'),
      h('div.shares',
        answers('Age', people.ages, AGES, people.fewest), answers('Gender', people.genders, GENDERS, people.fewest),
        part('How new players found us', people.cameFrom, source),
        part('Language', people.languages, (code) => (code ? languageName(code) : 'Unknown')),
        part('Town or city', people.cities, cityName)),
      h('p.muted', 'Age and gender are optional, so they only describe the players who answered. Places come from internet addresses and can be wrong.')),
  ];
}

/** Totals of what players said, once there are enough answers that nobody's can be guessed. */
const answers = (title, { answered, list }, choices, fewest) => (list
  ? h('div', shares(title, list, (name) => choices[name]), h('p.muted', plural(answered, 'answer')))
  : h('div', h('h3', title), h('p.muted', `${answered} of the ${fewest} answers needed. Totals show after that, so nobody’s answer can be guessed.`)));

/** Hours of the week as shaded squares: the darker or brighter, the more time people spent. */
function weekChart(grid) {
  const most = Math.max(...grid.flat());
  if (!most) return h('p.muted', 'Nothing yet.');
  const hour = (n) => `${String(n % 24).padStart(2, '0')}:00`;
  const when = (d, n) => `${DAYS[d]} ${hour(n)} to ${hour(n + 1)}`;
  const tip = h('div.tip', { hidden: true });
  const cells = grid.map((day) => day.map((n) => {
    const cell = h('i');
    if (n) cell.style.background = `color-mix(in oklab, var(--series) ${Math.round(15 + 85 * (n / most))}%, var(--bg))`;
    return cell;
  }));
  const [bestDay, bestHour] = grid.flatMap((day, d) => day.map((n, k) => [d, k, n])).reduce((a, b) => (b[2] > a[2] ? b : a));
  const plot = h('div.plot.week', {
    tabindex: 0, role: 'img', 'aria-label': `Time on screen by hour of the week. Busiest: ${when(bestDay, bestHour)}. Use the arrow keys to step through the hours.`,
  }, grid.flatMap((_, d) => [h('span', DAYS[d].slice(0, 3)), ...cells[d]]), h('span'), [0, 6, 12, 18].map((n) => h('span.hour', hour(n))), tip);
  let at = null;
  const clear = () => { if (at) cells[at[0]][at[1]].classList.remove('picked'); at = null; tip.hidden = true; };
  function pick(d, k) {
    clear();
    at = [d, k];
    const cell = cells[d][k];
    cell.classList.add('picked');
    tip.replaceChildren(h('b', screenTime(grid[d][k])), h('div.muted', when(d, k)));
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(Math.max(cell.offsetLeft + cell.offsetWidth / 2, half), plot.clientWidth - half)}px`;
    tip.style.top = `${cell.offsetTop - tip.offsetHeight - 6}px`;
  }
  const follow = ({ target }) => {
    const d = cells.findIndex((day) => day.includes(target));
    if (d >= 0) pick(d, cells[d].indexOf(target)); else clear();
  };
  plot.addEventListener('pointermove', follow);
  plot.addEventListener('pointerdown', follow);
  plot.addEventListener('pointerleave', clear);
  plot.addEventListener('blur', clear);
  plot.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[event.key];
    if (!step) return;
    event.preventDefault();
    const [d, k] = at ?? [bestDay, bestHour];
    pick(at ? (d + step[0] + 7) % 7 : d, at ? (k + step[1] + 24) % 24 : k);
  });
  return h('div.stack', h('p', `Busiest: ${when(bestDay, bestHour)}, on your clock.`), plot,
    h('details', h('summary', 'Show as a table'), table('Time on screen by hour of the week', [['Hour'], ...DAYS.map((d) => [d.slice(0, 3), 'num'])],
      Array.from({ length: 24 }, (_, k) => h('tr', h('th', { scope: 'row' }, hour(k)), grid.map((day) => h('td.num', day[k] ? screenTime(day[k]) : '–')))))));
}

/** One player's habits, on their own admin page. */
export function habitsCard({ visits, week, pages, cameFrom }) {
  return h('section.card', h('h2', 'Habits'),
    figures([[visits.n, 'visits in 30 days'], [visits.middle === null ? '–' : lasted(visits.middle), 'a typical visit']]),
    h('p.muted', `How they found Rackmates: ${cameFrom ? source(cameFrom) : 'joined before this was recorded'}.`),
    h('h3', 'When they’re here'), weekChart(week),
    pages.length > 0 && h('div.shares', shares('Time by page', pages, (p) => PAGES[p] ?? p, screenTime)));
}
