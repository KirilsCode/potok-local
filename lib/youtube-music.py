import json
import re
import sys
import time
from functools import partial
from urllib.parse import urlparse

try:
    import requests
    from ytmusicapi import YTMusic
    from ytmusicapi.exceptions import YTMusicError
except ImportError:
    print(json.dumps({"status": 424}), flush=True)
    raise SystemExit(1)


class MusicError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def browser_headers(copied):
    url = re.match(r'^\s*fetch\(\s*"([^"]+)"\s*,', copied)
    if not url:
        raise MusicError(400, "Скопируйте запрос через Copy as fetch (Node.js).")
    parsed = urlparse(url[1])
    if (parsed.scheme, parsed.netloc, parsed.path) != (
        "https", "music.youtube.com", "/youtubei/v1/browse"
    ):
        raise MusicError(400, "Нужен запрос browse со страницы music.youtube.com.")
    start = re.search(r'"headers"\s*:\s*\{', copied[url.end():])
    if not start:
        raise MusicError(400, "В скопированном запросе не найден раздел headers.")
    offset = url.end() + start.end() - 1
    try:
        raw, _ = json.JSONDecoder().raw_decode(copied[offset:])
    except ValueError:
        raise MusicError(400, "Chrome скопировал заголовки в другом формате.") from None
    headers = {
        key.lower(): value for key, value in raw.items()
        if isinstance(value, str) and "\r" not in value and "\n" not in value
    }
    if "SAPISIDHASH" not in headers.get("authorization", "") or not headers.get("cookie"):
        raise MusicError(400, "Скопируйте запрос из YouTube Music после входа в аккаунт.")
    keys = ("authorization", "cookie", "x-goog-authuser", "x-goog-visitor-id")
    selected = {key: headers[key] for key in keys if key in headers}
    return {
        **selected, "x-origin": "https://music.youtube.com",
        "content-type": "application/json", "accept": "*/*",
    }


def music_client(headers, session):
    session.request = partial(session.request, timeout=15)
    return YTMusic(auth=headers, requests_session=session)


def channel_links(value):
    if isinstance(value, dict):
        link = value.get("compactLinkRenderer")
        if link:
            channel = link.get("navigationEndpoint", {}).get("browseEndpoint", {}).get("browseId", "")
            if re.fullmatch(r"UC[0-9A-Za-z_-]{22}", channel):
                yield channel
        for child in value.values():
            yield from channel_links(child)
    elif isinstance(value, list):
        for child in value:
            yield from channel_links(child)


def connect(copied):
    headers = browser_headers(copied)
    with requests.Session() as session:
        music = music_client(headers, session)
        # The library's get_account_info exposes the display name but omits the channel ID.
        response = music._send_request("account/account_menu", {})
        menu = response["actions"][0]["openPopupAction"]["popup"]["multiPageMenuRenderer"]
        header = menu.get("header", {}).get("activeAccountHeaderRenderer")
        if not header:
            raise MusicError(401, "YouTube Music не распознал вход. Откройте библиотеку своего аккаунта и скопируйте свежий запрос.")
        channels = set(channel_links(menu.get("sections", [])))
        if len(channels) != 1:
            raise MusicError(401, "Не удалось определить канал. Откройте библиотеку своего аккаунта и скопируйте новый запрос.")
        name = header["accountName"]["runs"][0]["text"]
        return {"headers": headers, "name": name, "userId": channels.pop()}


def playlist_id(value):
    return value[2:] if value.startswith("VL") else value


def playlist_item(item):
    count = item.get("trackCount", item.get("count"))
    return {
        "id": playlist_id(item.get("playlistId") or item["id"]),
        "name": item["title"],
        "count": int(count) if str(count).isdecimal() else None,
        "writable": item.get("owned") is True,
    }


def duration_ms(item):
    seconds = item.get("duration_seconds")
    if isinstance(seconds, str) and re.fullmatch(r"[0-9]{1,6}", seconds.strip()):
        seconds = int(seconds)
    if type(seconds) in (int, float) and 0 < seconds < 864000:
        return round(seconds * 1000)
    clock = str(item.get("duration") or "").strip()
    if not re.fullmatch(r"[0-9]{1,3}:[0-5][0-9](?::[0-5][0-9])?", clock):
        return 0
    total = 0
    for part in clock.split(":"):
        total = total * 60 + int(part)
    return total * 1000


def track_item(item):
    if not isinstance(item, dict):
        item = {}
    album = item.get("album")
    artists = item.get("artists") or []
    names = []
    for artist in artists if isinstance(artists, list) else [artists]:
        name = artist.get("name") if isinstance(artist, dict) else artist
        if isinstance(name, str) and name.strip():
            names.append(name.strip())
    if not names and isinstance(item.get("artist"), str):
        names.append(item["artist"].strip())
    title = item.get("title")
    title = title.strip() if isinstance(title, str) else ""
    return {
        "id": item.get("videoId"),
        "title": title or "Недоступный трек",
        "artist": "; ".join(names),
        "artists": names,
        "album": album.get("name", "") if isinstance(album, dict) else album if isinstance(album, str) else "",
        "duration": duration_ms(item),
        "explicit": item.get("isExplicit"),
        "isrc": item.get("isrc") or "",
        "officialAudio": item.get("resultType") == "song",
        "unavailable": not title or not item.get("videoId") or item.get("isAvailable") is False,
    }


def read_playlist(music, ident, limit):
    for delay in (0, 0.7, 1.4):
        if delay:
            time.sleep(delay)
        try:
            return music.get_playlist(ident, limit=limit)
        except KeyError:
            continue
    raise MusicError(404, "YouTube Music не показал плейлист. Обновите список плейлистов и повторите попытку.")


def add_items(music, ident, ids):
    result = music.add_playlist_items(ident, ids, duplicates=True)
    if not isinstance(result, dict) or result.get("status") != "STATUS_SUCCEEDED":
        raise MusicError(409, "YouTube Music не подтвердил добавление треков. Повторите перенос.")
    added = {entry.get("videoId") for entry in result.get("playlistEditResults", []) if entry}
    confirmed = added
    if not set(ids).issubset(confirmed):
        tracks = read_playlist(music, ident, None)["tracks"]
        confirmed = added | {track.get("videoId") for track in tracks}
    return {"added": [value for value in ids if value in confirmed], "confirmed": all(value in confirmed for value in ids)}


def execute(music, operation, args):
    if operation == "playlists":
        items = music.get_library_playlists(limit=None)
        return [playlist_item(item) for item in items if item.get("playlistId") and item.get("title")]
    if operation == "playlist":
        item = read_playlist(music, args["id"], 1)
        if args["writable"] and not item.get("owned"):
            raise MusicError(403, "Выберите плейлист, который вы создали в YouTube Music.")
        return playlist_item(item)
    if operation == "tracks":
        playlist = read_playlist(music, args["id"], None)
        count = playlist.get("trackCount")
        return {
            "count": int(count) if str(count).isdecimal() else None,
            "items": [track_item(item) for item in playlist["tracks"]],
        }
    if operation == "search":
        return [
            track_item(item) for item in music.search(args["query"], filter=args["filter"], limit=8)
            if isinstance(item, dict) and item.get("videoId") and item.get("title") and item.get("isAvailable", True)
        ][:8]
    if operation == "lookup":
        item = music.get_song(args["id"])
        details = item.get("videoDetails")
        if not details or item.get("playabilityStatus", {}).get("status") != "OK":
            return None
        return {
            "id": details["videoId"], "title": details["title"],
            "artist": details.get("author", "").removesuffix(" - Topic"),
            "album": "", "duration": int(details.get("lengthSeconds") or 0) * 1000,
        }
    if operation == "create":
        ident = music.create_playlist(args["name"], "", privacy_status="PRIVATE")
        if not isinstance(ident, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", ident):
            raise MusicError(409, "YouTube Music не подтвердил создание плейлиста. Проверьте библиотеку.")
        return {"id": ident, "name": args["name"], "writable": True}
    if operation == "add":
        return add_items(music, args["id"], args["ids"])
    raise MusicError(400, "Неизвестная операция YouTube Music.")


def respond(message, music):
    operation = message["operation"]
    if operation == "connect":
        return connect(message["args"]["copied"])
    return execute(music, operation, message["args"])


def error_response(error):
    if isinstance(error, MusicError):
        return {"status": error.status, "error": str(error)}
    if isinstance(error, YTMusicError):
        code = re.search(r"HTTP (\d{3})", str(error))
        if code and code[1] == "429":
            return {"status": 429, "error": "YouTube Music временно ограничил запросы. Продолжите позже."}
        if not code or code[1] in ("400", "401", "403"):
            return {"status": 401, "error": "YouTube Music отклонил запрос. Проверьте подключение в разделе «Подключения»."}
    if isinstance(error, requests.RequestException):
        return {"status": 503, "error": "YouTube Music не ответил. Продолжите позже."}
    return {"status": 502, "error": "YouTube Music вернул неожиданный ответ. Повторите попытку."}


music = None
session = None
try:
    for line in sys.stdin:
        message = json.loads(line)
        try:
            if message["operation"] == "session":
                if session is not None:
                    session.close()
                session = requests.Session()
                music = music_client(message["args"]["headers"], session)
                result = {"value": True}
            else:
                result = {"value": respond(message, music)}
        except Exception as error:
            result = error_response(error)
        print(json.dumps({"id": message["id"], **result}, ensure_ascii=False), flush=True)
finally:
    if session is not None:
        session.close()
