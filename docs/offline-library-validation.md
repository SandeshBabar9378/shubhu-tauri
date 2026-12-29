# Shubhu offline library validation

This change consolidates the offline library and playback work validated in `SandeshBabar9378/shubhu-tauri-2` into `SandeshBabar9378/shubhu-tauri` from Build #37 (`c5d3f92`). It requires a rebuilt Shubhu app to exercise the Android bridge and Media3 changes. The app can use its current API, account, and playlist sync endpoints. There is no backend migration or separate backend dependency.

## What changed

- IndexedDB remains the authority for private audio. It now also stores browsed collection manifests and their cover images. An ordered ID join builds the offline view and download markers from locally readable audio records. Syncing remote download history does not prune the device's saved audio.
- The download manager keeps one job per track and up to two transfers. Collection requests share jobs. Pausing aborts byte transfers and retains the queue. An incomplete transfer resumes from saved bytes only when the server proves the resumed range belongs to the same representation. Otherwise it starts the incomplete track from the beginning. The private file and verified public receipt are separate states.
- Build #37 could delete a fully written MediaStore file if the provider's indexed size or MIME differed at verification, and the UI discarded the native failure detail. The publisher now checks the byte count written and the finalized readable file, tolerates equivalent MIME names, and tracks unfinished rows for cleanup. Retry can publish from private audio without another audio transfer. These are source-level fixes. The exact failure on Samsung My Files still needs on-device confirmation.
- Offline playback uses a finite local queue, with a native Media3 playlist on Android and a local browser audio queue elsewhere. Native item transitions update the frontend without a second advance. Public copies can be used directly when verified; private copies are staged for Media3 as needed. Large private-only queues may take longer to prepare the first time.
- Verified audio is published directly into the originating collection folder (for example `Music/Shubhu/Playlists/<Collection>/`). Shared audio bytes are reused and per-destination receipts are retained. Legacy song-folder copies can be migrated from stored audio when ownership and integrity checks pass.
- The mobile mini player supports touch swipe gestures, with the preferences stored in Settings.

Existing collections known only from old single downloads may need to be opened online once to recover missing membership and artwork. Artwork from an unavailable or non-CORS image host may fall back to Shubhu's bundled placeholder. Sources that do not expose a strong resume validator restart only the interrupted track. Android 8/9 retain the existing legacy write permission and scanning flow.

## Production identity and compatibility

- The Android application ID remains `com.shubhu.music`, the application name remains **Shubhu**, and the release build continues to use the original repository's `ANDROID_KEY_ALIAS`, `ANDROID_KEY_BASE64`, `ANDROID_KEY_PASSWORD`, and `ANDROID_STORE_PASSWORD` Actions secrets.
- Because the package ID and signing configuration are unchanged, installing the new APK over Build #37 is an in-place upgrade. It keeps existing application data, private IndexedDB downloads, and public files under `Music/Shubhu/Downloads`.
- The original Windows product name, binary identity, and installer defaults are preserved in `src-tauri/tauri.conf.json`. GitHub Actions builds the Android APK only and does not run Windows EXE/MSI jobs.

## References reviewed

- InnerTune uses the Media3 download index to restore state and observes changes through the download listener. [DownloadUtil.kt](https://github.com/z-huang/InnerTune/blob/HEAD/app/src/main/java/com/zionhuang/music/playback/DownloadUtil.kt)
- OuterTune wires persistent download state to its media cache and separates scanning shared device files from transfers. [DownloadUtil.kt](https://github.com/OuterTune/OuterTune/blob/HEAD/app/src/main/java/com/dd3boh/outertune/playback/DownloadUtil.kt)
- Auxio queries shared audio through MediaStore and interprets paths by storage volume. [MediaStore.kt](https://github.com/OxygenCobalt/Auxio/blob/HEAD/musikr/src/main/java/org/oxycblt/musikr/fs/mediastore/MediaStore.kt)
- AndroidX Media3 persists stop reasons and download metadata in its index. Its player handles transitions between local items. [DefaultDownloadIndex.java](https://github.com/androidx/media/blob/release/libraries/exoplayer/src/main/java/androidx/media3/exoplayer/offline/DefaultDownloadIndex.java)
- Android's storage and playback guidance covers pending MediaStore writes, playlist repeat and shuffle, and item-transition callbacks. [Shared media](https://developer.android.com/training/data-storage/shared/media) · [Downloads](https://developer.android.com/media/media3/exoplayer/downloading-media) · [Playlists](https://developer.android.com/media/media3/exoplayer/playlists) · [Player events](https://developer.android.com/media/media3/exoplayer/listening-to-player-events)

## Local checks

`npm test` runs the existing suites and new synthetic download, manifest, artwork, playback, native bridge, and mini-player swipe tests. Use `npx tsc --noEmit`, `npm run build`, and `node scripts/build-offline.mjs` for type checking and the two frontend builds.

The optional Chromium smoke tests use a disposable browser profile and a local production web build. Start `npm run start -- --hostname 127.0.0.1 --port 3197`, launch headless Chromium with an empty test profile and `--remote-debugging-port=9316`, then run `node tests/offline-browser-smoke.mjs` and `node tests/mini-player-browser-check.mjs`. The offline smoke script seeds synthetic IndexedDB audio, reloads with network disabled, checks the collection card and artwork, and observes ordered playback through the Media Session metadata. The mini-player script checks touch swipe gestures and persisted swipe preferences across reloads.

## Manual Android checklist

Install the signed Shubhu APK over the existing Build #37 installation without uninstalling first. The package ID (`com.shubhu.music`) and signing key are unchanged, so the upgrade should retain the existing private library and public Downloads. Use a spare test device or profile for destructive checks.

1. **In-place upgrade and public recovery.** Launch the upgraded Shubhu app and confirm existing Library data and downloads are still available. Download a track and open Downloads. If publication fails, note the error, turn on Airplane mode, and retry publication from the private copy. Confirm `Music/Shubhu/Downloads` remains readable in My Files.
2. **Samsung My Files.** Download AAC/M4A and Opus samples you have permission to use. Under **Internal storage → Music → Shubhu → Downloads → Song Name**, confirm the file exists, has a nonzero size and the expected extension, and plays in a second player. Check that retrying creates no duplicate. Android 10+ should not prompt for storage access when publishing. On Android 8/9, test the legacy prompt and check media scanning after granting permission.
3. **Partial collections.** Browse a playlist with several songs and download two nonadjacent songs from their individual menus. Compare it with a fully downloaded collection and an undownloaded collection. Repeat for Liked Songs, a shared playlist, an album, and a mix. The mark should appear on the first stored track. In Airplane mode, force-stop and reopen, reboot, and navigate away and back. Confirm only eligible collections appear with their cached artwork, and that each shows only playable tracks in original order. Delete the last private download through Shubhu and check that its mark and offline card disappear. Reconnect and confirm the complete online collection returns.
4. **Progress and pause.** On a slow connection, check the same download from the track row and player menu, then start a collection. Pause a running track and a queued track. Pause the collection and check that pending tracks stay stopped. Use two collections with a shared track to check that an active request can keep its transfer running. Force-stop while paused, reopen, and resume. Check that completed files remain and queues do not duplicate them.
5. **Background playback.** In Airplane mode, open a partial playlist and use Play All. Lock the screen before the first track finishes. Check that the next downloaded song starts once, with the new title and artist on the lock screen, notification, and in-app player. Test Next, Previous, shuffle, repeat one, repeat all, and stopping at the end with repeat off. Check that deleting a public copy still allows playback from the private copy.
6. **Public file ownership.** On a spare test installation, verify files in My Files, uninstall the app, and open the files again in the external player. This checks shared-storage persistence after uninstall.
7. **Mini-player gestures.** On a phone, check the mini-player touch swipe gestures, change the swipe preference in Settings, and confirm the preference survives a reload.
8. **Online regression.** Reconnect and check sign-in and guest mode, search, streaming, playlist sync, lyrics, artwork, local scanning and universal Back navigation. Check web and desktop offline playback on a device with existing IndexedDB downloads.
