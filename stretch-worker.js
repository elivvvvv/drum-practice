import { stretchLoop, stretchPart } from './stretch.js';

self.onmessage = ({ data }) => {
  const result = data.length ? { channels: stretchLoop(data.channels, data.length) } : stretchPart(data);
  self.postMessage(result, result.channels.map(channel => channel.buffer));
};
