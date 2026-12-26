import { makeTrack } from './track-model.mjs';
import { youtubeTrack } from './tracks.mjs';
export function parseYouTubeVideo(video, position = null) {
  return makeTrack('youtube',youtubeTrack(video),position);
}
export function parseYouTubeMusicTrack(record, position = null) {
  return makeTrack('youtube',record,position);
}
