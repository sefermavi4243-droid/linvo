"""Dub fitting: speed caps, slot rule, shortening ahead of the playhead without blocking."""
import asyncio
from types import SimpleNamespace

import app as server
import translator

LONG = " ".join(["çok uzun bir satır"] * 6)


def fake_job(lines: list[tuple[float, float, str]]) -> SimpleNamespace:
    sents = [{"start": a, "end": b, "src": "x", "tr": t} for a, b, t in lines]
    return SimpleNamespace(body=SimpleNamespace(target="tr"), sentences=sents, errors=[])


def test_speed_caps_stay_natural():
    assert server.CLONE_MAX_TEMPO * server.CLIENT_MAX_FIT < 1.2
    assert server.EDGE_MAX_RATE <= 20


def test_slot_matches_client_rule():
    s = [{"start": 0, "end": 2}, {"start": 5, "end": 6}, {"start": 6.2, "end": 8}]
    assert server._slot_of(s, 0) == 3.2  # long pause: capped at end + 1.2
    assert round(server._slot_of(s, 1), 2) == 1.2  # next starts right after
    assert round(server._slot_of(s, 2), 2) == 3.0  # last line: end + 1.2


def test_edge_fit_never_exceeds_rate_cap(monkeypatch):
    rates = []

    async def synth(text, voice, rate):
        rates.append(rate)
        return b"\0" * int(server.EDGE_BYTES_PER_SEC * 6)  # always 6 s long

    monkeypatch.setattr(server, "_synth", synth)
    asyncio.run(server._fit_edge_line("uzun satır", "tr-TR-AhmetNeural", 0, 2.0))
    assert max(rates) == server.EDGE_MAX_RATE


def test_look_ahead_shortens_only_long_lines(monkeypatch):
    calls = []

    async def condense(model, src, tr, ratio):
        calls.append(tr)
        return tr[:10]

    monkeypatch.setattr(translator, "condense_for_dub", condense)
    job = fake_job([(0, 2, "kısa"), (2.5, 4, "kısa satır"), (4.2, 5, LONG), (6, 9, "normal")])

    async def go():
        server._look_ahead(job, "kısa", "claude-test", 10)
        await asyncio.gather(*list(server.CONDENSING.values()))

    asyncio.run(go())
    assert calls == [LONG]
    assert server._condensed_now(job, LONG, "claude-test") == (LONG)[:10]


def test_condensed_waits_briefly_then_keeps_working(monkeypatch):
    gate = {}

    async def slow(model, src, tr, ratio):
        await gate["ev"].wait()
        return "kısa"

    monkeypatch.setattr(translator, "condense_for_dub", slow)
    job = fake_job([(0, 1, "uzun uzun uzun")])

    async def go():
        gate["ev"] = asyncio.Event()
        first = await server._condensed(job, "uzun uzun uzun", 2.0, "claude-slow", wait=0.05)
        gate["ev"].set()
        await asyncio.gather(*list(server.CONDENSING.values()))
        return first

    assert asyncio.run(go()) is None  # did not block the dub
    assert server._condensed_now(job, "uzun uzun uzun", "claude-slow") == "kısa"  # ready next time


def test_clone_queue_serves_nearest_line_and_drops_passed_ones():
    job = fake_job([(0, 2, "a"), (10, 12, "b"), (20, 22, "c"), (30, 32, "d")])
    job.playhead = 0.0
    order = []

    async def go():
        q = server._NearestFirst()
        gate = asyncio.Event()

        async def work(name):
            if name == "a":
                await gate.wait()  # hold the GPU while the others queue up
            order.append(name)
            return name

        async def req(name):
            try:
                return await q.run(server._line_rank(job, name), lambda: work(name))
            except server.StaleLine:
                return "stale:" + name

        tasks = [asyncio.create_task(req(n)) for n in ("a", "b", "c", "d")]
        await asyncio.sleep(0)
        job.playhead = 25.0  # seek while "a" is being made: "b" and "c" are now behind
        gate.set()
        return await asyncio.gather(*tasks)

    res = asyncio.run(go())
    assert res[1] == "stale:b" and res[2] == "stale:c"
    assert order == ["a", "d"]
