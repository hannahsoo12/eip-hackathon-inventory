"""Checks the Claude request and reply handling with a stand-in. No network, no key."""
import asyncio
import os
import unittest
from types import SimpleNamespace
from unittest import mock

from app import ai


def fake_client(text, stop_reason="end_turn", seen=None):
    async def create(**request):
        if seen is not None:
            seen.update(request)
        return SimpleNamespace(stop_reason=stop_reason,
                               content=[SimpleNamespace(type="text", text=text)])

    class Client:
        def __init__(self, **_):
            self.messages = SimpleNamespace(create=create)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return False

    return mock.patch.object(ai.anthropic, "AsyncAnthropic", Client)


@mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "test-placeholder"})
class ClaudeTest(unittest.TestCase):
    def test_photo_request_and_reply(self):
        seen = {}
        with fake_client('{"count": 40, "expiry": "2027-01-02"}', seen=seen):
            result = asyncio.run(ai.read_shelf("data:image/jpeg;base64,QUJD"))
        self.assertEqual(result, {"count": 40, "expiry": "2027-01-02"})
        self.assertEqual(seen["model"], "claude-haiku-5-5")
        self.assertEqual(seen["messages"][0]["content"][0]["source"],
                         {"type": "base64", "media_type": "image/jpeg", "data": "QUJD"})
        self.assertEqual(seen["output_config"]["format"]["type"], "json_schema")

    def test_explanation_keeping_numbers_is_accepted(self):
        with fake_client("Move 32 sets before 4:00."):
            self.assertIn("32", asyncio.run(ai.explain("Move 32 sets. Runs out at 4:00.")))

    def test_invented_number_or_refusal_is_rejected(self):
        for client in (fake_client("Move 99 sets."), fake_client("", "refusal")):
            with client, self.assertLogs("uvicorn.error"), self.assertRaises(ValueError):
                asyncio.run(ai.explain("Move 32 sets."))

    def test_provider_name(self):
        self.assertEqual(ai.provider(), "Claude")


if __name__ == "__main__":
    unittest.main()
