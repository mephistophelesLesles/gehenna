// Chapter 2, "The Dream Teller", as a visual novel. The text lives on the server, so it only reaches the browser once the chapter is opened.
// t = [start, end] in seconds inside vn/ch2-voice.mp3 (the Japanese voice). Each page plays only its own piece of the voice.
// lines = the English subtitles, ja = the Japanese line shown smaller underneath (players can switch it off).
// kind: emph = bigger red line. after = extra quiet seconds after the page.
// Want the full 20 seconds of quiet after "I'll give you 20 seconds."? Change that page's `after` to 20.
module.exports = {
  heading: 'Chapter 2',
  sub: 'The Dream Teller',
  voice: 'vn/ch2-voice.mp3',
  image: 'vn/ch2-scene.webp',
  imageAlt: 'A hooded girl with antlers and long pale hair holds a lit candle in the dark, her eyes closed, northern lights glowing behind her.',
  pages: [
    { t: [0.0, 3.8], image: true, lines: ['Close your eyes, and remember who you are.'], ja: '目を閉じて、自分が何者なのかを思い出して。' },
    { t: [4.97, 8.4], lines: ['Your past defines who you are.'], ja: 'あなたの過去が、今のあなたを形作っている。' },
    { t: [9.47, 11.6], after: 2.0, lines: ['I’ll give you 20 seconds.'], ja: '20秒だけ、時間をあげる。' },
    { t: [12.69, 17.05], lines: ['The memories of the past are what built the ‘you’.'], ja: 'これまでの記憶のひとつひとつが、今のあなたを築いてきた。' },
    { t: [18.15, 19.45], lines: ['No matter how difficult it is…'], ja: 'どれほど辛くても……' },
    { t: [20.35, 22.28], kind: 'emph', after: 1.5, lines: ['Do not forget it.'], ja: 'どうか、忘れないで。' }
  ]
};
