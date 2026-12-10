// Where saved files go, in words: the desktop app saves into Documents › Orba 2 Studio › <folder>; the web version
// (docs/WEB.md) hands each file to the browser as a download.
export const DOWNLOADS = 'your Downloads folder';
export const savedPlace = (flags, folder) => (flags?.web ? DOWNLOADS : `Documents › Orba 2 Studio › ${folder}`);
/** A path the host gave back -> its place in words ('Downloads/<name>' from the web host). null when not a download. */
export const downloadPlace = path => {
  const m = /^Downloads\/(.+)$/.exec(String(path || ''));
  if (!m) return null;
  return /\.zip$/i.test(m[1]) ? `${DOWNLOADS}, in ${m[1]}` : DOWNLOADS;   // files saved together come as one zip (web-host.js)
};
