# Chrome Web Store: copy and paste

**Name:** Namao - Video & File Downloader
**Category:** Tools
**Language:** English

**Summary** (from the manifest)
Find and save the videos, audio, images and files on the page you are viewing.

**Description**
Namao lists the media and files on the page you are viewing, so you can save them with one click.

- Video and audio: MP4, WebM, MOV, MP3, M4A and more
- Streams: HLS and DASH video, joined into one file, with a choice of quality or audio only
- Images and documents: save one, or all of them together
- Paste a direct link to download it
- Everything happens in your browser. No account, no ads, no tracking

How to use: open a page, start playing the video, click the Namao icon and choose Download.

What it does not do: Namao does not download from YouTube, does not save protected (DRM or encrypted) video, and does not save live streams while they are on air. Some websites will not work.

Please save only files that you own or have permission to keep.

## Privacy tab

**Single purpose**
Find the media and files on the page the user is viewing and save the ones the user chooses.

**Permission justifications**
- webRequest: Reads the address, type and size of media responses in the user's tabs, to list what can be downloaded. Requests are not blocked or changed with it.
- Host permissions (http and https): Media can be on any website and is usually served from a different domain than the page, so the list of domains cannot be known in advance.
- downloads: Saves the files the user chooses.
- scripting: Looks for video, audio, image and file addresses in the current page when the user opens the popup.
- storage: Keeps the list of found files and running downloads until the browser closes.
- unlimitedStorage: Large videos are put together in temporary storage before being saved.
- offscreen: Joins the parts of a streamed video into one file, which takes longer than a service worker may run.
- declarativeNetRequestWithHostAccess: Adds the page's address as the referrer to this extension's own download requests. The user's browsing requests are not changed.

**Remote code:** No. All code is in the package.
**Data collection:** Tick none of the boxes. Tick the three certification statements.
**Privacy policy URL:** the public address where you put privacy-policy.html
