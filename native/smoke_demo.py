"""Exercise only the extracted app's engine, from a disposable working directory."""
from http.client import HTTPConnection
from pathlib import Path
from subprocess import Popen
from tempfile import TemporaryDirectory
import json
import socket
import sys
import time

contents = Path(sys.argv[1]).resolve()
with TemporaryDirectory() as profile:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    child = Popen([contents / "Helpers/node", contents / "Resources/engine/server.mjs", "--native-demo"],
                  cwd=profile, env={"PATH": "", "PORT": str(port), "POTOK_DATA_DIR": profile})

    def request(path, body=None, expected=200):
        conn = HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            conn.request("GET" if body is None else "POST", "/api/" + path,
                         None if body is None else json.dumps(body), {"Content-Type": "application/json"})
            response = conn.getresponse()
            assert response.status == expected, (path, response.status)
            return json.loads(response.read())
        finally:
            conn.close()

    def snapshot(status):
        for _ in range(100):
            draft = request(path + "?demo=1")
            if draft["status"] == status:
                return draft
            time.sleep(0.05)
        raise AssertionError(draft["status"])

    try:
        for _ in range(100):
            assert child.poll() is None
            try:
                request("status?demo=1")
                break
            except ConnectionRefusedError:
                time.sleep(0.05)
        request("status", expected=403)
        request("drafts?demo=1", {"source": "apple"}, 403)
        for provider, playlist in [("youtube", "yt-night"), ("spotify", "sp-city")]:
            assert playlist in [p["id"] for p in request("playlists?demo=1&provider=" + provider)]
        for source, source_id, dest, target_id, size in [
            ("youtube", "yt-night", "spotify", "sp-city", 7),
            ("spotify", "sp-slow", "youtube", "yt-city", 8),
        ]:
            def target():
                db = json.loads((Path(profile) / "state.json").read_text())
                return next(item["ids"] for item in db["demo"][dest] if item["id"] == target_id)

            for attempt in range(2):
                start = request("drafts?demo=1", dict(source=source, sourceId=source_id,
                                                      dest=dest, targetId=target_id), 202)
                path = "drafts/" + start["id"]
                ready = snapshot("ready")
                assert len(ready["rows"]) == size
                before = target()
                choices = {"1": None}
                review = dict(sequence=1, generation=ready["reviewGeneration"], choices=choices,
                              reviewed=[], bulk=[], position=1)
                assert request(path + "/review?demo=1", review)["sequence"] == 1
                request(path + "/apply?demo=1", {"choices": choices}, 202)
                done = snapshot("done")
                result = "existing" if attempt else "added"
                outcomes = ([result, "skipped"] + [result] * 5 if source == "youtube" else
                            ["existing", "skipped"] + [result] * 5 + ["missing"])
                assert done["outcomes"] == outcomes and done["added"] == outcomes.count("added")
                assert request(path + "?demo=1")["outcomes"] == outcomes
                assert request("drafts?demo=1")[0]["id"] == done["id"]
                expected = [row["match"]["id"] for i, row in enumerate(ready["rows"]) if outcomes[i] == "added"]
                assert target() == before + expected
                assert len(set(target())) == len(target())
                assert not attempt or target() == before
            print(f"Packaged demo passed: {source} to {dest}, ordered report, zero repeat additions")
    finally:
        child.terminate()
        child.wait(timeout=5)
