import { randomUUID } from 'node:crypto';
import { AppError, sameRecording, normalize } from './tracks.mjs';

const songs = [
  ['Midnight City', 'M83', 'Hurry Up, We’re Dreaming'], ['Intro', 'The xx', 'xx'],
  ['Nightcall', 'Kavinsky', 'OutRun'], ['Teardrop', 'Massive Attack', 'Mezzanine'],
  ['A Walk', 'Tycho', 'Dive'], ['Windowlicker', 'Aphex Twin', 'Windowlicker'],
  ['Everything In Its Right Place', 'Radiohead', 'Kid A'], ['Breathe', 'Télépopmusik', 'Genetic World'],
  ['Digital Love', 'Daft Punk', 'Discovery'], ['Inspector Norse', 'Todd Terje', 'It’s Album Time'],
  ['Music Sounds Better With You', 'Stardust', 'Music Sounds Better With You'], ['Finally Moving', 'Pretty Lights', 'Taking Up Your Precious Time'],
  ['Kerala', 'Bonobo', 'Migration'], ['Kiara', 'Bonobo', 'Black Sands'],
  ['Avril 14th', 'Aphex Twin', 'Drukqs'], ['First Breath After Coma', 'Explosions in the Sky', 'The Earth Is Not a Cold Dead Place'],
  ['On the Nature of Daylight', 'Max Richter', 'The Blue Notebooks'], ['Weightless', 'Marconi Union', 'Ambient Transmissions Vol. 2'],
  ['All I Need', 'Air', 'Moon Safari'], ['Porcelain', 'Moby', 'Play'],
  ['Roads', 'Portishead', 'Dummy'], ['Soft Focus', 'Demo Artist', 'Demo Tape'],
];
const demoId = (provider, i) => provider === 'spotify' ? `SP${String(i).padStart(20, '0')}` : `YT${String(i).padStart(9, '0')}`;
const catalog = provider => songs.map(([title, artist, album], i) => ({
  id: demoId(provider, i), title, artist, album, duration: 180000 + i * 4820,
})).filter(track => provider === 'spotify' || track.title !== 'Soft Focus');

export function defaultDemo() {
  const list = (provider, id, name, indices) => ({ id, name, ids: indices.map(i => demoId(provider, i)) });
  return {
    spotify: [
      list('spotify', 'sp-night', 'Ночное радио', [0, 1, 2, 3, 4, 5, 6, 7]),
      list('spotify', 'sp-city', 'Город в движении', [8, 9, 10, 11, 12, 13]),
      list('spotify', 'sp-slow', 'Тихий час', [14, 15, 16, 17, 18, 19, 20, 21]),
    ],
    youtube: [
      list('youtube', 'yt-night', 'Ночное радио', [0, 1, 2, 3, 4, 5, 19]),
      list('youtube', 'yt-city', 'Город в движении', [8, 9, 11, 13, 14]),
      list('youtube', 'yt-sunday', 'Воскресное утро', [12, 14, 17, 18, 20]),
    ],
  };
}

export function demoProvider(provider, library, save) {
  const all = catalog(provider);
  const tracks = new Map(all.map(track => [track.id, track]));
  const playlist = id => {
    const item = library()[provider].find(item => item.id === id);
    if (!item) throw new AppError('Плейлист не найден.', 404);
    return item;
  };
  return {
    async playlists() {
      return library()[provider].map(({ id, name, ids }) => ({ id, name, count: ids.length }));
    },
    async tracks(id) {
      return playlist(id).ids.map(value => tracks.get(value)).filter(Boolean);
    },
    async search(track) {
      const query = normalize(track.title);
      return all.filter(item => sameRecording(track, item) ||
        [item.title, item.title + ' ' + item.artist, item.artist + ' ' + item.title]
          .some(label => normalize(label) === query)).slice(0, 10);
    },
    async lookup(id) { return tracks.get(id) || null; },
    async create(name) {
      const item = { id: randomUUID(), name, ids: [] };
      library()[provider].push(item);
      save();
      return { id: item.id, name };
    },
    async add(id, ids, added) {
      const item = playlist(id);
      for (const value of ids) {
        if (!item.ids.includes(value)) item.ids.push(value);
        added(value);
      }
      save();
    },
  };
}
