// A soul's picture, by character id (used for the thumbnails when the headmaster picks who goes on a map). Ids are unguessable.
const { getStore, connectLambda } = require('@netlify/blobs');
const { reply, ID, imageReply } = require('./lib/auth');

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') return reply(405, { error: 'GET only' });
  const id = String((event.queryStringParameters || {}).avatar || '');
  if (!ID.test(id)) return reply(404, { error: 'No image' });
  try {
    connectLambda(event);
    const c = await getStore('gehenna-characters').get(id, { type: 'json' });
    return c && c.image ? imageReply(c.image, 300) : reply(404, { error: 'No image' });
  } catch (e) { return reply(502, { error: 'Server error' }); }
};
