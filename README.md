# MediMove

Move hospital supplies before they run out or expire. AI NXT 2026, Challenge 03 prototype.
All wards, people and figures are simulated.

## Run it

```powershell
pip install -r requirements.txt
```

```powershell
python -m uvicorn app.main:app --port 8032
```

- Supervisor dashboard: http://localhost:8032
- Phone view (nurse and runner): http://localhost:8032/phone

Run the tests:

```powershell
python -m unittest -v
```

## Three-minute demo

1. **Dashboard:** Ward B is slightly short (2 sets, could run out 6:43 AM); Ward C has 32 sets likely to expire.
   Press **Start drip feed**. About 10 seconds later Ward B is 11 sets short, could run out around 6 AM
   (a simple rule says 4 AM) and is flagged as busier than usual. Approval waits until the feed finishes.
2. **Approve** the run.
3. **Phone, Runner tab:** scan out at Ward C.
4. Tick **Simulate lift**, tap **Pass the Level 3 lift**, then **Scan in at Ward B**. Both wait on the phone.
5. Show the dashboard still reads "Last seen: Ward C".
6. Untick the box. Both scans sync and the impact tiles update.
7. **Restart story**, then **Make Ward C busy** to show the system refusing it as a donor.

**Drip sensor feed (simulated):** scripted "new set opened" events for Ward B (4, 4, 5 sets an hour before
the demo, then 6, 7, 8) replace typed-in usage figures. No device or DripOMeter software is connected.
The story clock does not move while the feed plays. Events never change shelf stock; counts and scans do.
`POST /api/drip-events` takes one complete hour as `{"ward": "B", "hour": 1, "events": [{"event_id",
"device", "new_set", "volume_ml"}]}`.

**Low-stock SMS (simulated):** when a ward first runs low, the duty nurse and night supervisor get a
message, shown on the dashboard and the phone's SMS tab. Nothing is sent and no phone numbers are used.

**Delay SMS (simulated):** when a run is still not scanned in more than 10 minutes after pick-up, the
receiving ward's duty nurse and the night supervisor get one message with the last place it was seen.
A ward alerts again only after it recovers and runs low once more.

**ESG scorecard:** waste prevented (Environmental), wards covered and warning time (Social), approvals and
scanned handovers (Governance). Figures come from the demo's records. Money and weight use editable
placeholder assumptions (RM 5 and 30 g per set), which are not sourced. No carbon figure is claimed.

Extras: *Delay more than 15 minutes* after the scan-out raises a delay alert and a simulated SMS. A different count on the Nurse tab raises "Needs check".
*Planned bulk transfer* (before approving) sends 20 sets from Ward A to the Operating Theatre. Stock drops, but
usage and the forecast stay the same and no unusual-use flag appears. Ward A then runs short for real, so the
recommendation changes; press *Restart story* before the main demo. The schedule is simulated.

## What is real and what is simulated

| Part | Status |
|---|---|
| Demand forecast for busy wards | Trained model (`app/forecast.py`), learned from simulated usage only |
| Expiry risk, donor check, transfer quantity | Real Python rules (`app/engine.py`) |
| Unusual usage flag | Real statistical check on made-up history. Not a trained model |
| Live updates, offline scan queue, audit log | Real |
| QR scanning | Simulated: Row QR + Box QR data is pre-generated on the phone. The 5G + MEC path to the server is real, with measured latency shown on screen |
| SMS alerts | Simulated on screen. No SMS service is connected |
| Drip sensor feed | Simulated, scripted events. No sensor is connected |
| Photo counting and AI-written explanations | Claude or another model (below). Explanation seen working live with Claude. Photo counting not yet tested live |
| QR shelf scan (hybrid Row QR + Box QR) | Simulated QR data, real 5G + MEC round-trip. Latency measured and shown on phone + dashboard |
| 5G | Only when a phone with Wi-Fi off reaches a deployed server |
| Usage, wards, delivery time | Made up. The expiry calculation assumes a constant daily rate |

## AI demand forecast

Gradient boosting (scikit-learn) predicts a ward's use over the next hours from its usual daily pattern
and its last three hours. It applies to wards using at least one set an hour. Stock planning uses a
"high" estimate that demand stayed under about 8 times in 10 in testing.

Average error in sets over the next 8 hours, on newly simulated nights (lower is better):

| Method | All hours | During surges |
|---|---|---|
| AI model | 11.0 | 16.9 |
| Rule: current rate stays | 16.6 | 31.6 |
| Rule: ward's normal rate | 12.9 | 30.2 |

The dashboard shows the same test as a percentage score: 100% minus the total miss as a share of the sets
actually used. Busy times: AI 69%, better simple rule 45%. All times: AI 67%, better simple rule 62%.

The test data comes from the same simulator as the training data, so this shows the method works,
not how accurate it would be in a real hospital. Re-measure with:

```powershell
python -m app.forecast
```

Each busy ward's card also shows the **Simple rule** run-out time, for comparison with the model.
The server takes about 10 seconds to start while it trains.

## Connect Claude (temporary)

Stop any running demo server, then run this and paste your key when asked. The input is hidden and not saved.

```powershell
powershell -ExecutionPolicy Bypass -File .\start-demo-claude.ps1
```

Claude (`claude-haiku-5-5`) then reads shelf photos and words the explanations. It never chooses quantities.
An explanation that introduces a new number is discarded and the template is shown.
Calls are billed to your key: $0.10 per million input tokens and $0.50 per million output tokens
(prompts up to 100,000 tokens).
If a call fails, the reason is printed in the server window.

## Switch to another AI provider

Any OpenAI-compatible chat endpoint. Leave `ANTHROPIC_API_KEY` unset and set these before starting:

```powershell
$env:AI_BASE_URL = "<endpoint ending in /v1>"
$env:AI_API_KEY = "<your key>"
$env:AI_MODEL = "<text model>"
$env:AI_VISION_MODEL = "<model that accepts images>"
```

Keep the key out of the code and screenshots. Photos are sent to that provider, so use mock shelves only.

## Show it on 5G

The phone must reach the server over the internet: deploy it to a cloud server with HTTPS.
Set `DEMO_KEY` there so strangers cannot change the demo, and run a single server process.

```powershell
$env:DEMO_KEY = "<a long random phrase>"
```

Then turn Wi-Fi off on the phone. The runner screen shows the measured round-trip time.

The demo restarts from the beginning whenever the server restarts.
