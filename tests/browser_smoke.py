"""Optional end-to-end checks against a disposable local production build."""
import argparse
import csv
import os
import re
import secrets
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
NODE = ["node", "--import", "tsx"]
SEED = """
import { db, initSchema } from './src/server/db.ts';
import { seedTestData } from './tests/seed-test-data.ts';
import { hashPassword } from './src/server/auth.ts';
initSchema();
seedTestData();
db.prepare("INSERT INTO users(username,full_name,email,role,password_hash) VALUES ('demo','Demo','demo@example.invalid','Super Administrator',?)")
  .run(hashPassword(process.env.TEST_PASSWORD));
db.exec(`
  INSERT INTO users(username,full_name,email,role,password_hash,department_id)
    SELECT 'scopecheck','Test Supervisor','scope@example.invalid','Supervisor','',id FROM departments ORDER BY name LIMIT 1;
  UPDATE pbx_systems SET collection_enabled = 0, trunk_access_code='81';
  INSERT INTO pbx_systems (name, site_id, ip_address, system_id, collection_enabled, trunk_access_code)
    VALUES ('Test controller', 1, '192.0.2.10', '099', 0, '81');
  INSERT INTO sites (enterprise_id, name, site_code) VALUES (1, 'Branch', 'BRANCH');
  UPDATE pbx_systems SET site_id = (SELECT id FROM sites WHERE site_code='BRANCH') WHERE system_id='099';
  UPDATE report_schedules SET enabled = 0;
  INSERT INTO report_schedules(name,report_type,frequency,format,recipients,enabled)
    VALUES ('Former branch','daily_usage','daily','csv','review@example.invalid',0);
  INSERT INTO report_schedule_settings(schedule_id,filters_json) VALUES (last_insert_rowid(),'{"siteId":9999999}');
  INSERT INTO audit_logs(username,action,entity_type,details) VALUES ('all','UPDATE','users','Single operator event');
  WITH RECURSIVE counts(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM counts WHERE n<31)
  INSERT INTO audit_logs(username,action,entity_type,details)
    SELECT 'demo','UPDATE','users','Paging event '||n FROM counts;
  INSERT INTO tariff_plans (name) VALUES ('Alternate plan');
  INSERT INTO saved_reports (owner_id, name, report_type, filters_json)
    SELECT id, 'Damaged template', 'detailed_calls', '{broken' FROM users WHERE username = 'demo';
  INSERT INTO saved_reports (owner_id, name, report_type, filters_json)
    SELECT id, 'Old layout', 'detailed_calls', '{"columns":["Removed column"]}' FROM users WHERE username = 'demo';
  INSERT INTO billing_periods (period_code,start_date,end_date,status)
    VALUES ('2026-10','2026-10-01','2026-10-31','open');
  INSERT INTO notification_deliveries(channel, event_type, target, subject, payload_json, status, attempts, last_error)
    VALUES ('webhook','alert','Former endpoint','Old destination','{}','failed',1,'Webhook endpoint was removed.'),
           ('smtp','report','accounting@example.invalid','Monthly call report','{}','sent',1,NULL);
  DELETE FROM alert_events;
  INSERT INTO alert_events(pbx_id,logical_call_id,severity,title,details,acknowledged)
    VALUES (1,1,'warning','Older acknowledged','Check',1);
  WITH RECURSIVE counts(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM counts WHERE n<105)
  INSERT INTO alert_events(pbx_id,logical_call_id,severity,title,details)
    SELECT 1,1,'warning','Sample '||n,'Details' FROM counts;
  WITH RECURSIVE counts(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM counts WHERE n<105)
  INSERT INTO logical_calls (id,correlation_key,pbx_id,site_id,department_id,started_at,ended_at,
    total_duration_sec,billable_duration_sec,direction,destination_type,outcome,billing_status,
    calling_party,called_party,trunk_identifier,billing_period_id,base_cost_centavos,subscriber_charge_centavos,tax_centavos)
    SELECT 8100+n,'test'||n,1,1,1,'2026-12-11T08:00:00Z','2026-12-11T08:01:00Z',60,60,
      'OUTBOUND','MOBILE','ANSWERED','RATED','5500','T001','T001',2,1000,1200,144 FROM counts;
  UPDATE logical_calls SET leg_count=2, has_transfer=1 WHERE id=8103;
  INSERT INTO raw_smdr_records(id,pbx_id,raw_text,record_length,parse_status)
    VALUES(8001,1,printf('%160s','') || '8899',164,'parsed');
  INSERT INTO call_legs(raw_record_id,logical_call_id,pbx_id,parser_profile,started_at,duration_sec,
      calling_party,called_party,completion_status,parsed_fields_json,diagnostics_json)
    VALUES (8000,8103,1,'level2_207','2026-12-11T08:00:00Z',10,'5500','8899','A','null','{}'),
           (8001,8103,1,'level2_207','2026-12-11T08:00:10Z',50,'8899','T001','A',
            '[{"name":"calling_party","label":"Calling party","start":160,"end":164,"rawSlice":"8899","value":"8899"}]',
            '["Second leg warning"]');
  UPDATE logical_calls SET account_code='TEAM', ani='5559876' WHERE correlation_key IN ('test1', 'test2');
  UPDATE logical_calls SET direction='INBOUND', calling_party='T001', called_party='5500'
    WHERE correlation_key='test2';
  UPDATE call_legs SET trunk_number='T001' WHERE raw_record_id=8001;
`);
db.close();
"""


def check_layouts(page, resize):
    """Exercise actual navigation and tabs against the seeded production build."""
    modules = {
        "Dashboard": [],
        "Call Records": ["All Calls", "Unknown Extensions", "Unknown Trunks", "Unknown Account Codes", "Zero Usage"],
        "Call Accounting": ["December 2026 (open)"],
        "Tariff Plans": ["Rates and markup", "Dialing classifier", "Costing simulator"],
        "PBX Systems": [],
        "Organization": ["Structure & Sites", "Employees & Import", "Extensions & History",
                         "PH Numbering & Classifier", "Trunks & Account Codes"],
        "Reports": ["Summary", "Usage View", "Cost View"],
        "Alerts": ["Alert Feed", "Call Accounting Rules", "Delivery Log & Retries"],
        "SMDR Inspector": ["Live Verification", "Raw vs Parsed", "Quarantine (1)", "Import Capture", "Field Offset Map"],
        "Audit Logs": [],
        "Administration": ["Users & Access", "System & Appearance", "Backups", "Commissioning"],
        "Help": [],
    }
    main = page.get_by_role("main")
    checks = 0
    for theme in ("light", "dark"):
        resize(1440)
        if theme == "dark":
            with page.expect_response(lambda r: r.url.endswith("/me/appearance")) as saved:
                page.get_by_role("button", name="Switch to dark mode").click()
            assert saved.value.ok
        for module, tabs in modules.items():
            resize(1440)
            nav = page.locator(f'nav button[title="{module}"]')
            nav.click()
            expect(nav).to_have_attribute("aria-current", "page")
            expect(main.get_by_label("Loading view")).to_have_count(0)
            for tab in tabs or [None]:
                resize(1440)
                if tab:
                    selected = main.get_by_role("tab", name=tab, exact=True)
                    selected.click()
                    expect(selected).to_have_attribute("aria-selected", "true")
                page.evaluate("document.fonts.ready")
                for width in (1440, 768, 320):
                    resize(width)
                    context = (theme, module, tab, width)
                    assert page.evaluate('document.documentElement.classList.contains("dark")') == (theme == "dark"), context
                    assert not main.get_by_text("This view failed to load").count(), context
                    for role in ("button", "textbox", "combobox", "switch", "checkbox", "spinbutton", "radio"):
                        unnamed = main.get_by_role(role, name="", exact=True)
                        assert not unnamed.count(), (context, role, unnamed.first.evaluate("el => el.outerHTML.slice(0, 180)"))
                    undersized = main.evaluate("""root => Array.from(root.querySelectorAll('button, [role="switch"], td a'))
                        .filter(el => el.offsetHeight && (el.offsetHeight < 24 || el.offsetWidth < 24))
                        .map(el => [el.outerHTML.slice(0, 120), el.offsetWidth, el.offsetHeight])""")
                    assert not undersized, (context, undersized[:3])
                    checks += 1
            print(theme, module, "passed")
    print(f"{checks} layout checks passed")


def check_ui(page, url, password, layouts=False):
    def button(label):
        return page.get_by_role("button", name=label, exact=True)

    def navigate(fragment):
        page.evaluate("fragment => { location.hash = fragment }", fragment)

    def query():
        return parse_qs(urlsplit(page.url).fragment.partition("?")[2])

    def resize(width):
        page.set_viewport_size({"width": width, "height": 850})
        # Wait for the dashboard's ResizeObserver and canvas redraw, without eval.
        page.evaluate("""() => new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))""")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width

    def check_tab_feedback(name, message):
        tabs = page.get_by_role("tablist", name=name, exact=True)
        expect(message).to_be_visible()
        original = page.viewport_size["width"]
        # Read both positions in one frame, even if the viewport is still
        # scrolling after a resize. Separate reads can use different origins.
        def positions():
            return message.evaluate("""(banner, tray) =>
                [tray, banner].map(el => el.getBoundingClientRect().toJSON())""", tabs.element_handle())

        resize(1440)
        tray, banner = positions()
        assert banner["x"] >= tray["x"] + tray["width"], (name, tray, banner)
        assert banner["y"] < tray["y"] + tray["height"] and tray["y"] < banner["y"] + banner["height"], name
        resize(320)
        tray, banner = positions()
        assert banner["y"] >= tray["y"] + tray["height"], (name, tray, banner)
        assert message.evaluate("el => el.scrollWidth <= el.clientWidth + 1"), name
        resize(original)

    def check_tabs(name):
        group = page.get_by_role("tablist", name=name)
        tabs = group.get_by_role("tab")
        selected = group.locator('[aria-selected=true]')
        expect(selected).to_have_count(1)
        original = selected.get_attribute("id")
        selected.focus()
        for key, index in (("End", -1), ("ArrowRight", 0), ("ArrowLeft", -1), ("Home", 0)):
            page.keyboard.press(key)
            active = tabs.nth(index)
            expect(active).to_be_focused()
            expect(active).to_have_attribute("aria-selected", "true")
            expect(group.locator('[tabindex="0"]')).to_have_count(1)
            panel = page.locator("#" + active.get_attribute("aria-controls"))
            expect(panel).to_be_visible()
            expect(panel).to_have_attribute("aria-labelledby", active.get_attribute("id"))
        if selected.get_attribute("id") != original:
            page.locator("#" + original).click()

    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.goto(url)
    page.get_by_placeholder("Enter username").fill("demo")
    if not layouts:
        secret = page.get_by_placeholder("Enter password")
        page.route("**/auth/login", lambda route: route.fulfill(status=401, json={"error": "Invalid credentials."}), times=1)
        secret.fill("incorrect")
        secret.press("Enter")
        expect(secret).to_be_focused()
        expect(secret).to_have_attribute("aria-invalid", "true")
        expect(secret).to_have_attribute("aria-describedby", "micas-login-error")
    page.get_by_placeholder("Enter password").fill(password)
    page.locator("[type=submit]").click()
    chart = page.get_by_role("img", name="Distribution of calls by direction")
    expect(chart).to_be_visible()
    if layouts:
        check_layouts(page, resize)
        assert not errors, errors
        return
    expect(page.locator(".dash-gauge-stats")).to_contain_text("2 disabled")
    # An unavailable MFA status must be retryable. A verification typo must
    # keep the session and dialog open, including at the narrowest breakpoint.
    page.route("**/auth/mfa/status", lambda route: route.fulfill(status=503, json={"error": "Offline"}), times=1)
    security = button("Account security and MFA")
    security.click()
    resize(320)
    button("Retry security settings").click(timeout=5000)
    button("Re-verify Identity").click()
    recheck = page.locator("#reauth-pw")
    expect(recheck).to_be_focused()
    recheck.fill("incorrect")
    recheck.press("Enter")
    expect(page.get_by_role("dialog").get_by_role("alert")).to_contain_text("Incorrect password")
    expect(recheck).to_be_visible()
    recheck.fill(password)
    recheck.press("Enter")
    expect(page.get_by_text("Session re-verified", exact=False)).to_be_visible()
    page.keyboard.press("Escape")
    resize(1440)
    expect(chart).to_be_visible()
    # Reverification uses an authenticator code even though sign-in also
    # supports recovery codes. Render the enrolled state without enrolling.
    page.route("**/auth/mfa/status", lambda route: route.fulfill(json={
        "enabled": True, "recoveryCodesRemaining": 2, "secretsKeyConfigured": True,
    }), times=1)
    security.click()
    button("Re-verify Identity").click()
    totp = page.get_by_label("6-digit authenticator code", exact=True)
    expect(totp).to_have_attribute("inputmode", "numeric")
    totp.fill("12345")
    assert not totp.evaluate("field => field.checkValidity()")
    totp.fill("123456")
    assert totp.evaluate("field => field.checkValidity()")
    page.keyboard.press("Escape")
    expect(security).to_be_focused()
    # A live refresh must update both the badge and the expanded comparison.
    def dashboard_snapshot(route):
        body = route.fetch().json()
        calls = next(snapshot_counts)
        body["kpis"]["totalCalls"] = calls
        body["comparison"]["current"]["totals"]["calls"] = calls
        body["comparison"]["previous"]["totals"]["calls"] = 2
        route.fulfill(json=body)
    snapshot_counts = iter([3, 5])
    page.route("**/dashboard/summary?window=7d", dashboard_snapshot, times=2)
    button("Compare with previous period").click()
    compared = page.get_by_role("region", name="Previous period comparison")
    expect(compared).to_contain_text("3 vs 2")
    expect(page.locator(".dash-metric-delta").first).to_have_text("+50% vs previous 7 days")
    button("Pause live updates").click()
    button("Resume live updates").click()
    expect(compared).to_contain_text("5 vs 2")
    expect(page.locator(".dash-metric-delta").first).to_have_text("+150% vs previous 7 days")
    button("All time").click()
    expect(compared).to_have_count(0)
    expect(chart).to_be_visible()
    # Check session recovery and restore a real snapshot of the disposable fixture only.
    for api in ("status", "me"):
        page.route(f"**/auth/{api}", lambda route: route.fulfill(status=503, json={"error": "Temporarily unavailable"}), times=1)
        page.reload()
        expect(button("Retry connection")).to_be_focused()
        expect(page.get_by_placeholder("Enter username")).to_have_count(0)
        button("Retry connection").click()
        expect(chart).to_be_visible()

    # Restoring a cookie session must honor the server's enrollment prompt.
    def recommend_mfa(route):
        response = route.fetch()
        data = response.json()
        data["securityPolicy"]["mfaSetupRecommended"] = True
        route.fulfill(response=response, json=data)

    page.route("**/auth/me", recommend_mfa, times=1)
    page.reload()
    expect(button("Set up MFA")).to_be_visible()
    button("Dismiss").click()
    expect(button("Set up MFA")).not_to_be_visible()

    # A failed site lookup must not display "All sites" for an active site.
    sites = page.get_by_label("Global site filter")
    sites.select_option(label="Branch")
    selected_site = sites.input_value()
    expect(page).to_have_url(re.compile(r"[?&]site=" + selected_site + r"(&|$)"))
    page.route("**/organization/sites", lambda route: route.fulfill(status=503, json={"error": "Offline"}), times=1)
    page.reload()
    expect(button("Retry site list")).to_be_visible()
    expect(sites.locator("option:checked")).to_have_text("Site #" + selected_site)
    resize(320)
    with page.expect_response("**/organization/sites") as refreshed_sites:
        button("Retry site list").click()
    assert all(set(row) == {"id", "name"} for row in refreshed_sites.value.json()["sites"])
    expect(sites.locator("option:checked")).to_have_text("Branch")
    expect(button("Retry site list")).to_have_count(0)
    resize(1440)
    sites.select_option("all")
    expect(page).not_to_have_url(re.compile(r"[?&]site="))

    navigate("#/admin?tab=backups")
    chooser = page.get_by_label("Choose Backup File")
    expect(chooser).to_be_visible()
    resize(320)
    chooser.set_input_files({"name": "empty.db", "mimeType": "application/octet-stream", "buffer": b""})
    expect(page.get_by_role("alert")).to_contain_text("empty")
    chooser.set_input_files({"name": "archive.tar.gz", "mimeType": "application/octet-stream", "buffer": b"test"})
    expect(page.get_by_role("alert")).to_contain_text(".sqlite")
    invalid_file = {"name": "December-" + "X" * 99 + ".db", "mimeType": "application/octet-stream", "buffer": b"test"}
    chooser.set_input_files(invalid_file)
    upload = button("Upload & Restore")
    upload.click()
    dialog = page.get_by_role("dialog", name="Replace the active database?")
    expect(dialog.get_by_role("button", name="Cancel")).to_be_focused()
    expect(dialog).to_contain_text(invalid_file["name"])
    assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth")
    resize(320)
    page.keyboard.press("Escape")
    expect(upload).to_be_focused()
    page.get_by_role("tab", name="Commissioning").click()
    page.get_by_role("tab", name="Backups").click()
    expect(chooser).to_have_value("")
    expect(upload).to_have_count(0)
    chooser.set_input_files(invalid_file)
    upload.click()
    with page.expect_response("**/admin/backups/restore") as invalid:
        button("Confirm Restore").click()
    assert invalid.value.status == 400
    expect(page.get_by_role("alert")).to_contain_text("compatible MiCAS")
    expect(upload).to_be_focused()
    button("Clear").click()
    # A successful HTML gateway response must never become a database
    # download. Retrying uses the published snapshot, even on mobile.
    creations, held_files, transfers = [], [], []
    def record_snapshot(request):
        if request.url.endswith("/admin/backup") and request.method == "POST":
            creations.append(request.url)
    def record_download(download):
        transfers.append(download.suggested_filename)
    page.on("request", record_snapshot)
    page.on("download", record_download)
    page.route("**/admin/backups/*.db", lambda route: held_files.append(route), times=1)
    pending_creation = []
    page.route("**/admin/backup", lambda route: pending_creation.append(route), times=1)
    with page.expect_request("**/admin/backup"):
        button("Download Backup").click()
    draft_days = page.get_by_label("Raw SMDR (Days)")
    draft_days.fill("83")
    with page.expect_response("**/admin/backup") as created, page.expect_request("**/admin/backups/*.db") as first:
        pending_creation[0].continue_()
    snapshot_name = created.value.json()["fileName"]
    assert first.value.url.endswith("/" + snapshot_name)
    expect(button("Create Snapshot")).to_be_disabled()
    stored = button("Download " + snapshot_name)
    expect(stored).to_be_disabled()
    expect(draft_days).to_have_value("83")
    button("Discard retention draft").click()
    held_files[0].fulfill(status=200, content_type="text/html", body="<html>Gateway login</html>")
    failure = page.get_by_role("alert").filter(has_text=snapshot_name)
    expect(failure).to_be_focused()
    expect(failure).to_contain_text("Snapshot created")
    assert failure.evaluate("el => el.scrollWidth <= el.clientWidth")
    assert not transfers
    with page.expect_download() as download, page.expect_request(first.value.url):
        button("Retry download").press("Enter")
    assert download.value.suggested_filename == snapshot_name
    assert len(creations) == 1
    expect(button("Retry download")).to_have_count(0)
    page.remove_listener("request", record_snapshot)
    page.remove_listener("download", record_download)
    # A missing file refreshes the list and stops offering a stale retry.
    def without_snapshot(route):
        response = route.fetch()
        data = response.json()
        data["backups"] = [b for b in data["backups"] if b["fileName"] != snapshot_name]
        route.fulfill(response=response, json=data)
    page.route("**/admin/overview?*", without_snapshot, times=1)
    page.route(first.value.url, lambda route: route.fulfill(status=404, json={"error": "Gone"}), times=1)
    with page.expect_response("**/admin/overview?*"):
        stored.click()
    expect(failure).to_contain_text("no longer available")
    expect(stored).to_have_count(0)
    expect(button("Retry download")).to_have_count(0)
    failure.get_by_role("button", name="Dismiss").click()
    with TemporaryDirectory() as tmp:
        snapshot = Path(tmp) / "before.db"
        download.value.save_as(snapshot)
        chooser.set_input_files(snapshot)
        upload.click()
        pending_status = []
        page.route("**/auth/status", lambda route: pending_status.append(route), times=1)
        with page.expect_response("**/admin/backups/restore") as restored, page.expect_request("**/auth/status"):
            button("Confirm Restore").click()
        assert restored.value.ok, restored.value.text()[:200]
        assert restored.value.json()["collectorsStarted"]
    expect(page.get_by_text("Initializing MiCAS...")).to_be_visible()
    expect(page.get_by_placeholder("Enter username")).to_have_count(0)
    pending_status[0].continue_()
    expect(page.get_by_placeholder("Enter username")).to_be_visible()
    expect(page.get_by_text("Database restored.", exact=False)).to_be_visible()
    resize(320)
    resize(1440)
    page.get_by_placeholder("Enter username").fill("demo")
    page.get_by_placeholder("Enter password").fill(password)
    page.locator("[type=submit]").click()
    expect(chart).to_be_visible()

    # Check real parser and multipart boundaries without importing any records.
    endpoint = url + "/api/v1/smdr/import"
    headers = {"X-Requested-With": "MiCAS"}
    large_json = page.request.post(endpoint, headers=headers, data={"content": " " * (4 * 1024**2)})
    assert large_json.status == 413 and "4 MiB" in large_json.json()["error"]
    assert large_json.headers["cache-control"] == "no-store"
    for extra, status, detail in [(0, 400, "Invalid PBX"), (1, 413, "5 MiB")]:
        response = page.request.post(endpoint, headers=headers, multipart={
            "pbxId": "0", "file": {"name": "boundary.log", "mimeType": "text/plain",
                                  "buffer": b" " * (5 * 1024**2 + extra)}})
        assert response.status == status and detail in response.json()["error"], response.text()[:180]

    direction = page.locator(".dash-direction")
    for width in (390, 320, 1440, 1920):
        resize(width)
        expect(chart).to_be_visible()
        assert direction.evaluate("""card => {
            const ring = card.querySelector('.dash-donut-canvas').getBoundingClientRect();
            const legend = card.querySelector('.dash-donut-legend').getBoundingClientRect();
            return legend.top >= ring.bottom && legend.width >= ring.width &&
                Math.abs((legend.left + legend.right) - (ring.left + ring.right)) < 2;
        }"""), width
    resize(1440)
    topbar = page.locator(".app-topbar")
    rail = page.locator(".app-rail")
    header_labels = topbar.get_by_text("Sample Enterprise", exact=True).locator("..")
    assert header_labels.bounding_box()["width"] > 60
    for width in (320, 360, 375):
        resize(width)
        assert header_labels.bounding_box()["width"] <= 1
        assert topbar.evaluate("""bar => [...bar.querySelectorAll("button, select")].every(el => {
            const box = el.getBoundingClientRect()
            return !box.width || (box.left >= bar.getBoundingClientRect().left && box.right <= bar.getBoundingClientRect().right)
        })""")
    resize(1440)
    inset = rail.bounding_box()["y"]
    assert topbar.bounding_box()["y"] == inset
    page.evaluate("window.scrollTo(0, 520)")
    page.wait_for_function("window.scrollY > 400")
    assert topbar.bounding_box()["y"] == rail.bounding_box()["y"] == inset
    page.evaluate("window.scrollTo(0, 0)")
    row = direction.locator(".dash-donut-row").first
    row.focus()
    expect(row).to_have_attribute("data-highlighted", "true")
    expand = direction.get_by_role("button", name=re.compile("^Expand "))
    expand.click()
    dialog = page.get_by_role("dialog", name="Distribution of calls by direction")
    expect(dialog).to_be_visible()
    expect(dialog.locator("canvas")).to_be_visible()
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(expand).to_be_focused()

    page.get_by_role("button", name=re.compile(r"^Alerts(?: (?:99\+, )?\d+ open)?$")).click()
    expect(page.get_by_text("105 open alerts").first).to_be_visible()
    events = page.get_by_text("Alert Events", exact=True)
    smtp = page.get_by_text("Direct SMTP Delivery", exact=True)
    expect(smtp).to_be_visible()
    assert smtp.bounding_box()["x"] > events.bounding_box()["x"] + 300
    # A webhook change must not replace the operator's unfinished SMTP settings.
    host = page.get_by_label("SMTP Host", exact=True)
    host.fill("draft.example.invalid")
    locations = page.get_by_label("Global site filter")
    locations.select_option(label="Branch")
    button("Stay on page").click()
    expect(locations).to_have_value("all")
    expect(host).to_have_value("draft.example.invalid")
    branch_id = locations.locator("option", has_text="Branch").get_attribute("value")
    navigate("#/alerts?site=" + branch_id)
    button("Stay on page").click()
    expect(host).to_have_value("draft.example.invalid")
    assert "site" not in query()
    pending_webhooks = []
    page.route("**/notifications/webhooks", lambda route: pending_webhooks.append(route), times=1)
    button("Add Webhook").click()
    form = page.get_by_role("form", name="Webhook settings")
    long_name = "W" * 100
    form.get_by_label("Name", exact=True).fill(long_name)
    form.get_by_label("Endpoint URL", exact=False).fill("https://example.invalid/notify")
    with page.expect_request("**/notifications/webhooks"):
        button("Create Webhook").click()
    expect(button("Add Webhook")).to_be_disabled()
    pending = pending_webhooks[0]
    webhook_fixture = {**pending.request.post_data_json, "id": 99, "secretSource": "none", "revision": "a" * 64}
    pending.fulfill(status=201, json={"webhook": webhook_fixture})
    name = page.get_by_text(long_name, exact=True)
    expect(name).to_be_visible()
    for width in [320, 768, 1440]:
        resize(width)
        assert name.evaluate("el => el.getBoundingClientRect().right <= el.closest('.glass-panel').getBoundingClientRect().right")
    expect(host).to_have_value("draft.example.invalid")

    # A stale edit cannot replace another endpoint. Recovery leaves the SMTP draft alone.
    resize(320)
    button("Edit webhook " + long_name).click()
    wh_name = form.get_by_label("Name", exact=True)
    expect(wh_name).to_be_focused()
    wh_name.fill("My draft")
    page.route("**/notifications/webhooks/99", lambda route: route.fulfill(
        status=409, json={"error": "Webhook changed."}), times=1)
    with page.expect_request("**/notifications/webhooks/99") as edit:
        form.get_by_role("button", name="Save Changes").click()
    assert edit.value.post_data_json["expectedRevision"] == webhook_fixture["revision"]
    feedback = page.get_by_text("Webhook changed.", exact=True)
    expect(feedback).to_be_in_viewport()
    expect(feedback.locator("..")).to_be_focused()
    expect(wh_name).to_have_value("My draft")
    page.route("**/notifications/settings", lambda route: route.fulfill(json={
        "webhooks": [{**webhook_fixture, "name": "Changed by admin", "revision": "b" * 64}]}), times=1)
    button("Discard webhook edits and reload").click()
    expect(wh_name).to_have_value("Changed by admin")
    expect(host).to_have_value("draft.example.invalid")
    form.get_by_role("button", name="Cancel").click()
    resize(1440)

    # A different operator removes or replaces the recipient list while this form is open.
    current = page.request.get(url + "/api/v1/notifications/settings").json()["smtp"]
    changed = page.request.put(url + "/api/v1/notifications/smtp", headers=headers, data={
        **current, "expectedRevision": current["revision"], "alertRecipients": "new@example.invalid",
    })
    assert changed.ok
    button("Save SMTP").click()
    expect(page.get_by_role("alert")).to_contain_text("SMTP settings changed")
    expect(host).to_have_value("draft.example.invalid")
    button("Add Webhook").click()
    form.get_by_label("Name", exact=True).fill("Keep this draft")
    button("Discard SMTP edits and reload").click()
    expect(page.get_by_label("Alert & PBX collector email recipients")).to_have_value("new@example.invalid")
    expect(form.get_by_label("Name", exact=True)).to_have_value("Keep this draft")
    form.get_by_role("button", name="Cancel").click()
    host.fill("draft.example.invalid")
    recipient = page.get_by_label("Test recipient email")
    recipient.fill("unfinished")
    expect(button("Send Test")).to_be_disabled()
    # Test delivery has its own validation. An incomplete address cannot block the settings form.
    resize(320)
    button("Save SMTP").click()
    smtp_saved = page.get_by_text("SMTP notification settings saved.", exact=True)
    expect(smtp_saved).to_be_in_viewport()
    expect(recipient).to_have_value("unfinished")
    resize(1440)

    # A test must use the reviewed configuration. Disable it from another session
    # before letting the request reach the disposable server. No email goes out.
    smtp_form = page.get_by_role("form", name="SMTP settings")
    smtp_form.get_by_label("From address").fill("test@example.invalid")
    smtp_form.get_by_label("Enabled", exact=True).check()
    with page.expect_response("**/notifications/smtp") as saved_smtp:
        button("Save SMTP").click()
    reviewed = saved_smtp.value.json()["smtp"]
    recipient.fill("test@example.invalid")
    pending_test = []
    page.route("**/notifications/smtp/test", lambda route: pending_test.append(route), times=1)
    with page.expect_request("**/notifications/smtp/test"):
        button("Send Test").click()
    expect(recipient).to_be_disabled()
    expect(button("Sending…")).to_be_disabled()
    assert pending_test[0].request.post_data_json["expectedRevision"] == reviewed["revision"]
    assert page.request.put(url + "/api/v1/notifications/smtp", headers=headers, data={
        **reviewed, "expectedRevision": reviewed["revision"], "enabled": False,
    }).ok
    with page.expect_response("**/notifications/smtp/test") as stale_test:
        pending_test[0].continue_()
    assert stale_test.value.status == 409
    expect(page.get_by_role("alert")).to_contain_text("SMTP settings changed")
    expect(button("Send Test")).to_be_disabled()
    button("Reload SMTP settings").click()
    expect(smtp_form.get_by_label("Enabled", exact=True)).not_to_be_checked()
    expect(recipient).to_have_value("test@example.invalid")
    expect(recipient).to_be_enabled()
    with page.expect_response("**/alerts/count*") as delivery_count:
        page.get_by_role("tab", name="Delivery Log & Retries").click()
    assert delivery_count.value.json()["openAlerts"] == 105
    expect(page.get_by_text("Notification delivery log & retries", exact=True)).to_be_visible()
    expect(smtp).to_be_hidden()
    log = page.get_by_role("region", name="Notification delivery log")
    expect(log.get_by_text("Monthly call report")).to_be_visible()
    expect(log).to_contain_text("across all sites")
    # Model a large queue and an attempt that changed while its page was open.
    def delivery_pages(route):
        data = route.fetch().json()
        page_number = int(parse_qs(urlsplit(route.request.url).query)["page"][0])
        item = dict(data["items"][0], channel="smtp", status="failed", target="ops@example.invalid",
                    manual_retries=2, subject="Queued report", last_error="offline", revision="a"*64)
        ids = range(16, 1, -1) if page_number == 1 else [1]
        route.fulfill(json=dict(data, page=page_number, total=16, items=[dict(item, id=i) for i in ids],
                                counts=dict(sent=0, pending=0, retrying=0, failed=16)))
    page.route("**/notifications/deliveries?*", delivery_pages, times=2)
    log.get_by_role("button", name="Refresh", exact=True).click()
    navigation = log.get_by_role("navigation", name="Delivery pages")
    navigation.get_by_role("button", name="Next").press("Enter")
    expect(navigation).to_contain_text("16–16 of 16")
    expect(log.get_by_role("region", name="Delivery attempts table")).to_be_focused()
    expect(log).to_contain_text("Manual retries 2")
    resize(320)
    assert log.locator("table").evaluate("t => t.parentElement.scrollWidth <= t.parentElement.clientWidth")
    page.route("**/notifications/deliveries/*/retry", lambda route: route.fulfill(
        status=409, json={"error":"Delivery changed. Review the latest attempt before retrying."}), times=1)
    with page.expect_request("**/notifications/deliveries/*/retry") as retry_delivery:
        log.get_by_role("button", name="Retry delivery #1 to ops@example.invalid").click()
    assert retry_delivery.value.post_data_json == {"expectedRevision":"a"*64}
    expect(log.get_by_role("alert")).to_contain_text("Delivery changed")
    expect(log.get_by_text("Monthly call report")).to_be_visible()
    resize(1440)
    pending_log = []
    page.route("**/notifications/deliveries?*", lambda route: pending_log.append(route), times=1)
    with page.expect_request("**/notifications/deliveries?*"):
        log.get_by_label("Filter delivery status").select_option("failed")
    expect(log.get_by_text("Loading delivery log…")).to_be_visible()
    expect(log.get_by_text("Monthly call report")).to_have_count(0)
    pending_log[0].continue_()
    expect(log.get_by_role("status")).to_contain_text("0 sent · 0 queued · 1 failed")
    expect(log.get_by_role("button", name=re.compile("^Retry"))).to_have_count(0)
    resize(320)
    assert log.evaluate("el => el.scrollWidth <= el.clientWidth")
    assert log.locator("table").evaluate("t => t.parentElement.scrollWidth <= t.parentElement.clientWidth")
    page.route("**/notifications/deliveries?*", lambda route: route.fulfill(
        status=503, json={"error": "Delivery log offline"}), times=1)
    log.get_by_role("button", name="Refresh", exact=True).click()
    expect(log.get_by_role("alert")).to_contain_text("Delivery log offline")
    expect(log.get_by_role("status")).to_have_count(0)
    button("Retry loading").click()
    expect(log.get_by_text("Old destination")).to_be_visible()
    resize(1440)
    page.get_by_role("tab", name="Alert Feed").click()
    button("Acknowledged").click()
    expect(page.get_by_text("Older acknowledged")).to_be_visible()
    button("Open alerts (105)").press("Enter")
    expect(button("Open")).to_have_attribute("aria-pressed", "true")
    with page.expect_request(lambda req: "/alerts?" in req.url and "expectedRevision=" in req.url) as paged_alerts:
        button("Next").click()
    assert "throughId=" in paged_alerts.value.url
    expect(page.get_by_text("105 events · Page 2 of 2")).to_be_visible()
    button("View call #1").first.click()
    expect(page.get_by_text("Call Record #1", exact=True)).to_be_visible()
    assert query()["call"] == ["1"]
    page.keyboard.press("Escape")
    expect(page.locator("dialog")).to_be_hidden()
    page.go_back()
    expect(page.get_by_text("105 open alerts").first).to_be_visible()

    # A manual refresh must update the site-scoped badge even when a different
    # operator acknowledged the event. Per-event controls need distinct names.
    expect(button("Open alerts (105)")).to_be_visible()
    feed = page.request.get(url + "/api/v1/alerts?includeRules=0&status=open").json()["events"]
    first, second = feed[:2]
    assert page.request.post(url + "/api/v1/alerts/" + str(first["id"]) + "/acknowledge", headers=headers).ok
    button("Refresh alerts").click()
    expect(button("Open alerts (104)")).to_be_visible()
    ack = button(f"Acknowledge alert #{second['id']} — {second['title']}")
    ack.press("Enter")
    expect(button("Open alerts (103)")).to_be_visible()
    expect(ack).to_have_count(0)
    expect(page.get_by_role("button", name=re.compile("^Acknowledge alert #")).first).to_be_focused()
    check_tab_feedback("Alerts workspace view", page.get_by_role("status").filter(has_text=f"Alert #{second['id']} acknowledged."))

    page.get_by_role("tab", name="Call Accounting Rules").click()
    high = page.get_by_role("group", name="High-cost call", exact=True)
    high.get_by_role("spinbutton").fill("0.75")
    # The bell must reach the open feed without discarding rule drafts.
    button("Open alerts (103)").press("Enter")
    region = page.get_by_role("region", name="Alert events", exact=True)
    expect(region).to_be_focused()
    expect(button("Open")).to_have_attribute("aria-pressed", "true")
    expect(region).to_contain_text("103 events · Page 1 of 2")
    button("Acknowledge all open (103)").press("Enter")
    confirm = page.get_by_role("dialog", name="Acknowledge open alerts?")
    third, fourth = feed[2:4]
    def acknowledge(event):
        assert page.request.post(url + f"/api/v1/alerts/{event['id']}/acknowledge", headers=headers).ok

    acknowledge(third)
    with page.expect_response("**/alerts/acknowledge-all") as stale:
        confirm.get_by_role("button", name="Acknowledge 103 alerts").press("Enter")
    assert stale.value.status == 409
    expect(page.get_by_role("alert")).to_contain_text("Alerts changed")
    expect(button("Retry alerts")).to_be_focused()
    resize(320)
    button("Retry alerts").press("Enter")
    expect(region).to_be_focused()
    expect(region).to_contain_text("102 events · Page 1 of 2")
    resize(1440)
    acknowledge(fourth)
    button(f"Acknowledge alert #{fourth['id']} — {fourth['title']}").press("Enter")
    expect(page.get_by_text(f"Alert #{fourth['id']} was already acknowledged.", exact=True)).to_be_visible()
    expect(button("Open alerts (101)")).to_be_visible()
    acknowledge(feed[4])
    button("Next").press("Enter")
    expect(button("Retry alerts")).to_be_focused()
    button("Retry alerts").press("Enter")
    expect(region).to_contain_text("100 events · Page 1 of 1")
    button("Acknowledge all open (100)").press("Enter")
    confirm.get_by_role("button", name="Acknowledge 100 alerts").press("Enter")
    expect(region).to_contain_text("No matching alert events recorded.")
    expect(button("Open alerts (0)")).to_be_visible()
    expect(region).to_be_focused()
    page.get_by_role("tab", name="Call Accounting Rules").click()
    expect(high.get_by_role("spinbutton")).to_have_value("0.75")
    page.route("**/alerts?*", lambda route: route.fulfill(
        status=503, json={"error": "Rules offline"}), times=1)
    button("Refresh alerts").click()
    expect(page.get_by_role("alert")).to_contain_text("Rules offline")
    expect(page.get_by_text("No departmental spend recorded yet.")).to_have_count(0)
    button("Retry alerts").click()
    expect(high.get_by_role("spinbutton")).to_have_value("0.75")
    # Another operator commits while our original threshold draft is still open.
    rules = page.request.get(url + "/api/v1/alerts", headers=headers).json()["rules"]
    high_id = next(rule["id"] for rule in rules if rule["rule_type"] == "high_cost_centavos")
    rule_url = url + "/api/v1/alerts/rules/" + str(high_id)
    assert page.request.put(rule_url, headers=headers, data={"thresholdValue": 725}).ok
    with page.expect_response(rule_url) as conflict:
        high.get_by_role("button", name="Save", exact=True).click()
    assert conflict.value.status == 409
    expect(high.get_by_role("alert")).to_contain_text("7.25 PHP")
    expect(high.get_by_role("spinbutton")).to_have_value("0.75")
    expect(high.get_by_role("button", name="Save", exact=True)).to_be_disabled()
    resize(320)
    assert high.evaluate("el => el.scrollWidth <= el.clientWidth")
    high.get_by_role("button", name="Keep my edit").press("Enter")
    with page.expect_response(lambda r: "/alerts/rules/" in r.url) as saved_threshold:
        high.get_by_role("button", name="Save", exact=True).click()
    assert saved_threshold.value.json()["thresholdValue"] == 75
    expect(high.get_by_role("button", name="Save", exact=True)).to_have_count(0)
    # A background refresh cannot silently rebase an old draft.
    high.get_by_role("spinbutton").fill("2")
    assert page.request.put(rule_url, headers=headers, data={"thresholdValue": 125}).ok
    button("Refresh alerts").click()
    expect(high.get_by_role("alert")).to_contain_text("1.25 PHP")
    button("Use saved value").click()
    expect(high.get_by_role("spinbutton")).to_have_value("1.25")
    resize(1440)
    repeated = page.get_by_role("group", name="Repeated destination", exact=True)
    repeated.get_by_role("spinbutton").fill("1.5")
    expect(repeated.get_by_role("alert")).to_contain_text("whole number")
    expect(repeated.get_by_role("button", name="Save")).to_be_disabled()
    button("Dashboard").click()
    button("Stay on page").click()
    expect(repeated.get_by_role("spinbutton")).to_have_value("1.5")
    repeated.get_by_role("spinbutton").fill("3")
    resize(320)
    repeated.get_by_role("button", name="View calls").click()
    chip = button("Remove filter Repeated destination · 3+ calls per PBX")
    expect(chip).to_be_visible()
    assert query()["repeatMin"] == ["3"]
    page.reload()
    expect(chip).to_be_visible()
    chip.click()
    expect(chip).to_have_count(0)
    assert "repeatMin" not in query()
    resize(1440)

    navigate("#/calls?from=2026-12-10&departmentId=1&billingPeriodId=2"
             "&minSubtotal=1200&sort=duration:asc&limit=50&page=2")
    expect(page.get_by_text("Page 2 of 3").first).to_be_visible()
    page.reload()
    expect(page.get_by_text("Page 2 of 3").first).to_be_visible()
    amount = page.get_by_label("Min subscriber subtotal PHP")
    expect(amount).to_have_value("12")
    assert query()["departmentId"] == ["1"] and query()["billingPeriodId"] == ["2"]
    page.locator(".skip-to-content").focus()
    page.keyboard.press("Enter")
    expect(page.locator("main")).to_be_focused()
    assert query()["page"] == ["2"]
    button("Export").click()
    # A focused error must survive new notifications even when the stack fills up.
    page.evaluate("""() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: async () => { throw new Error('Copy denied') } } })""")
    copy = button("Copy CSV")
    copy.click()
    toast = page.get_by_role("alert").filter(has_text="Clipboard write unavailable").first
    close_toast = toast.get_by_role("button", name="Dismiss notification")
    close_toast.focus()
    copy.evaluate("el => { for (let i = 0; i < 5; i++) el.click() }")
    expect(page.locator(".ui-toast-item")).to_have_count(5)
    expect(close_toast).to_be_focused()
    page.evaluate("() => { delete navigator.clipboard }")
    page.locator(".ui-toast-item button").evaluate_all("items => items.forEach(button => button.click())")
    expect(toast).to_have_count(0)
    with page.expect_download() as download:
        button("Export all 105").click()
    with download.value.path().open(encoding="utf-8-sig", newline="") as stream:
        assert len(list(csv.reader(stream))) == 106  # header plus both API batches
    amount.fill("12.345")
    expect(page.get_by_role("alert").filter(has_text="two decimal places")).to_be_visible()
    expect(button("Export")).to_be_disabled()

    navigate("#/calls?call=999999")
    missing = page.get_by_role("dialog", name="Call Record #999999")
    expect(missing.get_by_role("alert")).to_contain_text("not found")
    expect(missing.get_by_role("tab")).to_have_count(0)
    expect(missing.get_by_role("button", name="Retry loading")).to_have_count(0)
    missing.get_by_role("button", name="Close", exact=True).click()
    expect(missing).to_be_hidden()

    # The first leg has expired raw data and unreadable legacy fields. The second is intact.
    page.route("**/calls/8103", lambda route: route.fulfill(status=503, json={"error":"Detail unavailable"}), times=1)
    navigate("#/calls?call=8103")
    detail = page.get_by_role("dialog", name="Call Record #8103")
    expect(detail.get_by_role("alert")).to_contain_text("Detail unavailable")
    detail.get_by_role("button", name="Retry loading").click()
    detail.get_by_role("tab", name="Timeline (2)").click()
    detail.get_by_role("button", name="Inspect leg 2").click()
    leg = detail.get_by_label("Call leg", exact=True)
    expect(leg).to_have_value("1")
    resize(320)
    field = detail.get_by_role("button", name="Calling party", exact=True)
    field.focus()
    page.keyboard.press("Enter")
    raw = detail.get_by_role("region", name="Raw SMDR record")
    expect(raw.locator("mark")).to_have_text("8899")
    page.wait_for_function("""() => {
        const mark = document.querySelector('dialog mark');
        const field = mark?.getBoundingClientRect();
        return field && field.right <= innerWidth && field.left >= 0;
    }""")
    detail.get_by_role("tab", name="Diagnostics").click()
    expect(detail.get_by_text("Second leg warning")).to_be_visible()
    leg.select_option("0")
    expect(detail.get_by_text("Some saved diagnostics could not be read.")).to_be_visible()
    detail.get_by_role("tab", name="Parsed Fields").click()
    expect(detail.get_by_text("Some saved fields could not be read.")).to_be_visible()
    detail.get_by_role("tab", name="Raw SMDR").click()
    expect(detail.get_by_text("Raw capture unavailable.", exact=False)).to_be_visible()
    detail.get_by_role("tab", name="Lifecycle").click()
    expect(detail.get_by_text("Receipt time unavailable", exact=False)).to_be_visible()
    navigate("#/calls")
    expect(page.locator("dialog")).to_be_hidden()
    # Select a specific exception with the keyboard and retain the PBX on reload.
    navigate("#/calls?view=unknown_extensions&from=2026-12-11&to=2026-12-11")
    group = page.get_by_role("button", name=re.compile("Filter extension 5500 on"))
    expect(group).to_be_visible()
    summary = page.get_by_role("region", name="Unattributed extensions summary table")
    expect(summary).to_contain_text("₱1,411.20")
    resize(320)
    for label in ("From", "To"):
        date = page.get_by_label(label, exact=True)
        assert date.evaluate("""el => {
            const box = el.getBoundingClientRect(), label = el.previousElementSibling.getBoundingClientRect();
            return label.top >= box.top && label.bottom <= box.bottom && box.right <= innerWidth;
        }""")
    group.focus()
    page.keyboard.press("Enter")
    chip = button("Clear extension 5500 on PBX #1")
    expect(chip).to_be_visible()
    expect(page.get_by_role("heading", name="Calls from Unknown or Unassigned Extensions")).to_be_focused()
    assert query()["exceptionPbx"] == ["1"] and query()["exceptionExt"] == ["5500"]
    page.reload()
    expect(chip).to_be_visible()
    call = page.get_by_role("button", name=re.compile("Open call #8205 for extension 5500"))
    expect(call).to_be_visible()
    call.focus()
    page.keyboard.press("Enter")
    expect(page.get_by_role("dialog", name="Call Record #8205")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("dialog")).to_be_hidden()
    expect(chip).to_be_visible()
    page.route("**/calls/exceptions?*", lambda route: route.fulfill(status=503, json={"error":"Directory unavailable"}), times=1)
    chip.click()
    expect(page.get_by_text("Extension data unavailable.")).to_be_visible()
    check_tab_feedback("Call Records views", page.get_by_role("alert").filter(has_text="Directory unavailable"))
    expect(page.get_by_text("Distinct calls", exact=True)).to_have_count(0)
    expect(group).to_have_count(0)
    button("Retry").click()
    expect(group).to_be_visible()
    button("Unassigned on Date").click()
    expect(page.get_by_text("No extension exceptions match the current filters.")).to_be_visible()
    button("Reset").click()
    expect(group).to_be_visible()
    assert "exceptionPbx" not in query() and "exceptionExt" not in query()

    navigate("#/calls?view=zero_usage&from=2026-12-10&to=2026-12-31")
    inventory = page.get_by_role("table", name="Zero usage inventory")
    expect(inventory).to_be_visible()
    expect(inventory.get_by_text("Collection Gap", exact=False).first).to_be_visible()
    assert inventory.evaluate("t => t.scrollWidth <= t.parentElement.clientWidth")
    period = page.locator("#zero-period")
    start = page.get_by_label("Zero usage start date")
    end = page.get_by_label("Zero usage end date")
    expect(period).to_contain_text("2026-12-10 to 2026-12-31")
    def long_gap(route):
        response = route.fetch()
        data = response.json()
        data["siteGaps"][0].update(hasCollectionGap=True, gapReasons=["PBX" * 60])
        route.fulfill(response=response, json=data)
    page.route("**/calls/exceptions?*", long_gap, times=1)
    start.fill("")
    expect(period).to_contain_text("2026-12-01 to 2026-12-31")
    expect(start).to_have_value("")
    expect(end).to_have_value("2026-12-31")
    resize(320)
    reason = page.get_by_text("PBX" * 60)
    expect(reason).to_be_visible()
    assert reason.evaluate("el => el.scrollWidth <= el.clientWidth")
    resize(1440)
    page.get_by_label("Search assigned extensions").fill("missing-team-999")
    expect(inventory).to_contain_text("No assigned extensions match")
    page.get_by_label("Zero usage start date").fill("2027-01-01")
    expect(inventory).to_contain_text("Inventory unavailable.")
    expect(start).to_have_attribute("aria-invalid", "true")
    expect(period).not_to_contain_text("2026-12-31")
    button("Reset").click()
    expect(period).to_contain_text("Applied period")
    expect(start).to_have_value("")
    expect(end).to_have_value("")
    expect(start).to_have_attribute("aria-invalid", "false")
    expect(page.get_by_label("Search assigned extensions")).to_have_value("")
    navigate("#/calls")
    resize(390)
    page.get_by_label("Sort calls by").select_option("duration")
    page.get_by_role("button", name=re.compile("Open call #")).first.click()
    expect(button("Close detail")).to_be_visible()
    page.keyboard.press("Escape")
    button("Open navigation menu").click()
    expect(page.locator("dialog")).to_be_visible()
    resize(1200)
    expect(page.locator("dialog")).to_be_hidden()
    assert page.evaluate("document.body.style.overflow") != "hidden"

    # Appearance changes are previews until saved. Test the smallest supported width.
    palette = button("Workspace appearance")
    appearance = page.get_by_role("dialog", name="Workspace appearance")
    root = page.locator("html")
    resize(320)
    palette.click()
    expect(appearance).to_be_visible()
    expect(appearance.get_by_role("button", name="Wooden")).to_be_visible()
    assert appearance.evaluate("e => e.getBoundingClientRect().right <= innerWidth && e.scrollWidth <= e.clientWidth")
    appearance.get_by_role("button", name="Wooden").click()
    expect(root).to_have_attribute("data-accent-hue", "wooden")
    appearance.get_by_label("Backdrop blur").press("Home")
    expect(root).to_have_css("--glass-blur", "8px")
    page.keyboard.press("Escape")
    expect(palette).to_be_focused()
    expect(root).to_have_attribute("data-accent-hue", "burgundy")
    expect(root).to_have_css("--glass-blur", "20px")
    resize(1200)
    palette.click()
    appearance.get_by_role("button", name="Purple").click()
    appearance.get_by_label("Glass opacity").press("End")
    with page.expect_response(lambda r: r.url.endswith("/me/appearance")) as personal:
        appearance.get_by_role("button", name="Save changes").click()
    assert personal.value.json()["appearance"] == {"accentHue": "purple", "glassTintPct": 92}
    expect(appearance).to_be_hidden()

    # A stale modal can cancel back to the new settings. A quick toggle must
    # preserve a palette another tab changed after that cancellation.
    account_style = url + "/api/v1/me/appearance"
    palette.click()
    appearance.get_by_role("button", name="Wooden").click()
    assert page.request.put(account_style, headers=headers, data={"accentHue": "teal"}).ok
    with page.expect_response("**/me/appearance") as stale_style:
        appearance.get_by_role("button", name="Save changes").click()
    assert stale_style.value.status == 409
    expect(appearance.get_by_role("alert")).to_contain_text("changed elsewhere")
    expect(root).to_have_attribute("data-accent-hue", "wooden")
    appearance.get_by_role("button", name="Cancel").click()
    expect(root).to_have_attribute("data-accent-hue", "teal")
    assert page.request.put(account_style, headers=headers, data={"accentHue": "purple", "glassTintPct": 92}).ok
    # The toolbar shortcut updates just the account's mode.
    toggle = page.get_by_role("button", name=re.compile(r"^Switch to (dark|light) mode$"))
    expect(toggle).to_have_attribute("title", "Switch to dark mode")
    with page.expect_response(lambda r: r.url.endswith("/me/appearance")) as quick:
        toggle.click()
    assert quick.value.request.method == "PATCH"
    assert quick.value.json()["appearance"] == {"colorMode": "dark", "accentHue": "purple", "glassTintPct": 92}
    expect(toggle).to_have_attribute("title", "Switch to light mode")
    button("Administration").click()
    admin = page.get_by_role("heading", name="Administration & Operations")
    expect(admin).to_be_visible()
    expect(page.locator("html")).to_have_class(re.compile(r"\bdark\b"))
    page.reload()
    expect(admin).to_be_visible()
    expect(toggle).to_have_attribute("title", "Switch to light mode")

    # Responsive forms must share an explicit choice and never silently assign a department.
    resize(1440)
    expect(page.get_by_role("row").filter(has_text="demo").get_by_text("Your account")).to_be_visible()
    role = page.get_by_label("New user role")
    role.select_option("Supervisor")
    assigned = page.get_by_label("Assigned Department")
    expect(assigned).to_have_value("")
    depts = assigned.locator("option").evaluate_all("options => options.map(o => o.value).filter(Boolean)")
    assert len(depts) >= 3
    expect(assigned.locator("option").nth(1)).to_contain_text(" · #" + depts[0])
    resize(320)
    account_form = page.get_by_role("form", name="Create operator account")
    expect(account_form.get_by_label("Username")).to_have_attribute("maxlength", "40")
    expect(account_form.get_by_label("New user password")).to_have_attribute("maxlength", "128")
    assert role.evaluate("el => el.clientWidth >= 220")
    resize(1440)
    department = page.get_by_role("combobox", name="Department for scopecheck")
    department.select_option(depts[1])
    resize(320)
    expect(department).to_have_value(depts[1])
    page.get_by_role("tab", name="Backups").click()
    raw_days = page.get_by_label("Raw SMDR (Days)")
    raw_days.fill("87")
    page.get_by_role("tab", name="Users & Access").click()
    with page.expect_response("**/admin/users/*/department") as changed:
        department.locator("..").get_by_role("button", name="Save").click()
    assert changed.value.ok and changed.value.request.post_data_json["expectedDepartmentId"] == int(depts[0])
    assert len(changed.value.request.post_data_json["expectedDepartmentRevision"]) == 64
    assert len(changed.value.request.post_data_json["expectedRevision"]) == 64
    expect(department).to_be_enabled()
    expect(assigned).to_have_value("")
    expect(department).to_have_value(depts[1])
    resize(1440)
    expect(department).to_have_value(depts[1])
    check_tab_feedback("Administration sections", page.get_by_role("status").filter(has_text="Department saved."))
    user_row = page.get_by_role("row").filter(has_text="scopecheck")
    page.route("**/admin/overview?*", lambda route: route.fulfill(status=503, json={"error": "Overview offline"}), times=1)
    user_row.get_by_role("button", name="Deactivate").click()
    with page.expect_response("**/admin/users/*/toggle") as disabled:
        button("Deactivate user").click()
    assert disabled.value.ok and disabled.value.request.post_data_json["active"] is False
    assert len(disabled.value.request.post_data_json["expectedRevision"]) == 64
    expect(page.get_by_text("Showing the last loaded account details.", exact=False)).to_be_visible()
    expect(user_row.get_by_role("button", name="Deactivate")).to_be_disabled()
    expect(button("Retry overview")).to_be_focused()
    button("Retry overview").press("Enter")
    user_row.get_by_role("button", name="Activate", exact=True).click()
    expect(user_row.get_by_role("button", name="Deactivate")).to_be_enabled()
    # A second admin changes the same operator while the first is editing.
    account = next(u for u in page.request.get(url + "/api/v1/admin/overview", headers=headers).json()["users"]
                   if u["username"] == "scopecheck")
    operator_path = url + "/api/v1/admin/users/" + str(account["id"])
    resize(320)
    trigger = button("Reset password for scopecheck")
    trigger.click()
    dialog = page.get_by_role("dialog", name="Reset password for scopecheck")
    new_password = dialog.get_by_label("New password (8–128 characters)")
    confirmation = dialog.get_by_label("Confirm new password")
    apply_reset = button("Apply Password Reset")
    expect(new_password).to_be_focused()
    assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth")
    new_password.fill("FirstFixture123")
    confirmation.fill("NotMatching123")
    apply_reset.click()
    expect(dialog.get_by_role("alert")).to_contain_text("do not match")
    expect(new_password).to_have_value("FirstFixture123")
    confirmation.fill("FirstFixture123")
    # A step-up challenge must preserve the draft and never replay the change.
    page.route("**/reset-password", lambda route: route.fulfill(status=403, json={
        "error": "Verify your identity", "reauthRequired": True,
    }), times=1)
    apply_reset.click()
    expect(recheck).to_be_focused()
    recheck.fill(password)
    recheck.press("Enter")
    expect(recheck).not_to_be_visible()
    expect(new_password).to_have_value("FirstFixture123")
    expect(apply_reset).to_be_enabled()
    assert page.request.post(operator_path + "/reset-password", headers=headers, data={
        "expectedRevision": account["accessRevision"], "newPassword": "OtherFixture123",
    }).ok
    with page.expect_response(operator_path + "/reset-password") as stale_reset:
        apply_reset.click()
    assert stale_reset.value.status == 409
    expect(dialog.get_by_role("alert")).to_contain_text("Account changed")
    expect(apply_reset).to_be_disabled()
    page.keyboard.press("Escape")
    expect(trigger).to_be_focused()
    resize(1440)
    trigger.click()
    expect(new_password).to_have_value("")
    new_password.fill("FreshFixture123")
    confirmation.fill("FreshFixture123")
    with page.expect_response(operator_path + "/reset-password") as fresh_reset:
        confirmation.press("Enter")
    assert fresh_reset.value.ok
    expect(dialog).not_to_be_visible()
    expect(trigger).to_be_focused()
    # Refresh after a conflicting department change must retain both choices.
    department.select_option(depts[0])
    assert page.request.patch(operator_path + "/department", headers=headers, data={
        "departmentId": int(depts[2]), "expectedDepartmentId": int(depts[1]),
    }).ok
    with page.expect_response(operator_path + "/department") as stale_department:
        department.locator("..").get_by_role("button", name="Save").click()
    assert stale_department.value.status == 409
    expect(user_row.get_by_role("alert")).to_contain_text("Your selection was")
    resize(320)
    button("Keep my selection").click()
    expect(department).to_have_value(depts[0])
    with page.expect_response(operator_path + "/department") as resolved:
        department.locator("..").get_by_role("button", name="Save").click()
    assert resolved.value.ok and resolved.value.request.post_data_json["expectedDepartmentId"] == int(depts[2])
    expect(department).to_be_enabled()
    resize(1440)
    expect(assigned).to_have_value("")
    page.get_by_role("tab", name="Backups").click()
    expect(raw_days).to_have_value("87")
    button("Dashboard").click()
    button("Discard changes").click()
    button("Administration").click()
    expect(admin).to_be_visible()

    check_tabs("Administration sections")
    # Never present a failed read as an empty, editable checklist.
    page.route("**/admin/commissioning", lambda route: route.fulfill(
        status=503, json={"error": "Checklist offline"}), times=1)
    page.get_by_role("tab", name="Commissioning").click()
    step = page.get_by_role("checkbox", name=re.compile("Configure Enterprise Sites"))
    expect(page.get_by_role("alert")).to_contain_text("Checklist offline")
    expect(step).to_have_count(0)
    button("Reload checklist").click()
    expect(step).not_to_be_checked()
    page.route("**/admin/commissioning", lambda route: route.fulfill(
        status=503, json={"error": "Update unconfirmed"}), times=1)
    step.click()
    expect(page.get_by_role("alert")).to_contain_text("Update unconfirmed")
    button("Reload checklist").click()
    expect(step).not_to_be_checked()
    with page.expect_response("**/admin/commissioning") as recorded:
        step.click()
    assert recorded.value.ok and recorded.value.request.post_data_json == {
        "section": "wizard", "key": "site_area", "checked": True}
    expect(step).to_be_checked()
    resize(320)
    resize(1440)
    page.reload()
    page.get_by_role("tab", name="Commissioning").click()
    expect(step).to_be_checked()

    # A changed retention selection must clear the old preview and confirmation.
    page.get_by_role("tab", name="Backups").click()
    backup_input = page.get_by_label("Choose Backup File")
    backup_input.focus()
    expect(backup_input).to_be_focused()
    with TemporaryDirectory() as tmp:
        path = Path(tmp) / "large.db"
        with path.open("wb") as backup:
            backup.truncate(50 * 1024**2 + 1)
        backup_input.set_input_files(path)
        expect(page.get_by_role("alert")).to_contain_text("50 MiB")
        expect(backup_input).to_have_value("")
    with page.expect_response("**/admin/retention/preview") as preview:
        button("Run Archival & Purge Now").click()
    token = preview.value.json()["previewId"]
    resolved_count = preview.value.json()["counts"]["parseErrors"]
    expect(page.get_by_text(f"Resolved quarantine records: {resolved_count:,}", exact=True)).to_be_visible()
    page.route("**/admin/retention/run", lambda route: route.fulfill(
        status=409, json={"error": "Review a new preview"}), times=1)
    with page.expect_request("**/admin/retention/run") as run:
        button("Confirm Run").click()
    assert run.value.post_data_json["previewId"] == token
    expect(page.get_by_role("alert").filter(has_text="Review a new preview")).to_be_visible()
    expect(button("Confirm Run")).to_have_count(0)
    expect(page.get_by_text("Dry-Run Retention Impact Preview")).to_have_count(0)
    button("Preview Impact").click()
    expect(page.get_by_text("Dry-Run Retention Impact Preview")).to_be_visible()

    # The form must never turn blank or out-of-range input into another deletion rule.
    resize(320)
    retention = page.get_by_role("form", name="Data retention policy")
    raw_days = retention.get_by_label("Raw SMDR (Days)")
    run_now = button("Run Archival & Purge Now")
    save_retention = button("Save Retention Policy")
    for value in ("", "1", "7.5", "3651"):
        raw_days.fill(value)
        expect(raw_days).to_have_value(value)
        expect(raw_days).to_have_attribute("aria-invalid", "true")
        expect(button("Preview Impact")).to_be_disabled()
        expect(save_retention).to_be_disabled()
        expect(run_now).to_be_disabled()
    raw_days.fill("87")
    policy_url = url + "/api/v1/admin/retention"
    previous = page.request.get(policy_url, headers=headers).json()
    assert page.request.put(policy_url, headers=headers, data={
        "expectedRevision": previous["retentionRevision"], "rawRecordsDays": 99,
    }).ok
    with page.expect_response(policy_url) as stale_save:
        save_retention.click()
    assert stale_save.value.status == 409
    expect(retention.get_by_role("alert")).to_contain_text("saved policy changed")
    expect(raw_days).to_have_value("87")
    expect(run_now).to_be_disabled()
    button("Keep my draft").click()
    with page.expect_response(policy_url) as saved_settings:
        save_retention.click()
    assert saved_settings.value.ok and saved_settings.value.json()["policy"]["rawRecordsDays"] == 87
    expect(button("Discard retention draft")).to_have_count(0)
    # Use only a no-op selection in the disposable database.
    for field in retention.get_by_role("spinbutton").all():
        field.fill("0")
    run_now.click()
    expect(retention.get_by_role("button", name="Cancel")).to_be_focused()
    assert retention.evaluate("el => el.scrollWidth <= el.clientWidth")
    assert retention.get_by_role("group").evaluate(
        "el => el.getBoundingClientRect().top >= 64 && el.getBoundingClientRect().bottom <= innerHeight")
    page.keyboard.press("Escape")
    expect(run_now).to_be_focused()
    with page.expect_response("**/admin/retention/preview") as empty_preview:
        run_now.click()
    selection = empty_preview.value.json()
    assert selection["totalDatabaseRows"] == selection["counts"]["backupsToPrune"] == selection["counts"]["spoolSegmentsToPrune"] == 0
    # Lose the response after a real no-op commit. Refresh history without resubmitting.
    committed = []
    def lose_run_response(route):
        response = route.fetch()
        assert response.ok
        committed.append(response.json()["policy"]["lastRunSummary"])
        route.fulfill(status=502, json={"error": "Gateway lost response"})

    page.route("**/admin/retention/run", lose_run_response, times=1)
    # The confirmation scrolls into view and focuses Cancel after the preview renders.
    expect(retention.get_by_role("button", name="Cancel")).to_be_focused()
    with page.expect_response(lambda response: response.url.endswith("/admin/overview?includeAudit=0")) as refreshed:
        with page.expect_response("**/admin/retention/run") as lost:
            button("Confirm Run").press("Enter")
        assert lost.value.status == 502 and len(committed) == 1
    assert refreshed.value.ok
    expect(retention.get_by_role("alert")).to_contain_text("could not be confirmed")
    expect(retention).to_contain_text(committed[0])
    expect(raw_days).to_have_value("0")
    expect(button("Confirm Run")).to_have_count(0)
    expect(run_now).to_be_focused()
    run_now.click()
    expect(retention.get_by_role("button", name="Cancel")).to_be_focused()
    with page.expect_response("**/admin/retention/run") as manual:
        button("Confirm Run").click()
    assert manual.value.ok and manual.value.json()["policy"]["rawRecordsDays"] == 87
    expect(retention.get_by_role("status")).to_contain_text("still unsaved")
    expect(raw_days).to_have_value("0")
    expect(run_now).to_be_focused()
    button("Discard retention draft").click()
    expect(raw_days).to_have_value("87")
    resize(1440)

    # Saving a shared style must neither publish our private choice nor reset it.
    page.get_by_role("tab", name="System & Appearance").click()
    defaults = page.get_by_role("group", name="Default color mode")
    expect(defaults.get_by_role("button", name="Light")).to_have_attribute("aria-pressed", "true")
    with page.expect_response(lambda r: r.url.endswith("/system/theme") and r.request.method == "PUT") as save:
        button("Save Theme to Server").click()
    assert save.value.json()["uiTheme"]["colorMode"] == "light"
    expect(button("Save Theme to Server")).to_be_enabled()
    expect(page.get_by_role("group", name="Surface style")).to_have_count(0)
    expect(button("Solid")).to_have_count(0)
    expect(button("Console")).to_have_count(0)
    expect(root).to_have_attribute("data-accent-hue", "purple")
    expect(root).to_have_css("--glass-tint", "0.92")
    expect(button("Burgundy")).to_have_attribute("aria-pressed", "true")
    button("Preview workspace defaults").click()
    expect(root).to_have_attribute("data-accent-hue", "burgundy")
    expect(root).to_have_css("--glass-tint", "0.78")
    appearance.get_by_role("button", name="Cancel").click()
    expect(root).to_have_attribute("data-accent-hue", "purple")
    expect(root).to_have_css("--glass-tint", "0.92")
    # A full save from a stale tab cannot clobber another operator's defaults.
    shared_style = url + "/api/v1/system/theme"
    assert page.request.put(shared_style, headers=headers, data={"accentHue": "teal"}).ok
    with page.expect_response(lambda r: r.url == shared_style and r.request.method == "PUT") as stale_defaults:
        button("Save Theme to Server").click()
    assert stale_defaults.value.status == 409
    expect(page.get_by_text("Workspace defaults changed elsewhere.", exact=False)).to_be_visible()
    expect(button("Teal")).to_have_attribute("aria-pressed", "true")
    with page.expect_response(lambda r: r.url == shared_style and r.request.method == "PUT"):
        button("Burgundy").click()
    expect(button("Save Theme to Server")).to_be_enabled()
    blur = page.get_by_label("Backdrop blur")
    blur.focus()
    with page.expect_response(lambda r: r.url == shared_style and r.request.method == "PUT") as interrupted:
        page.keyboard.down("ArrowRight")
        page.keyboard.press("Tab")
        page.keyboard.up("ArrowRight")
    assert interrupted.value.json()["uiTheme"]["glassBlurPx"] == 21
    expect(blur).to_have_value("21")
    blur.press("Home")
    with page.expect_response(lambda r: r.url.endswith("/system/theme") and r.request.method == "PUT"
                              and r.request.post_data_json.get("glassBlurPx") == 9) as changed:
        page.keyboard.press("ArrowRight")
    assert changed.value.json()["uiTheme"]["glassBlurPx"] == 9
    expect(blur).to_be_focused()
    expect(root).to_have_css("--glass-blur", "9px")
    palette.click()
    appearance.get_by_role("button", name="Restore workspace defaults").click()
    expect(root).to_have_attribute("data-accent-hue", "burgundy")
    expect(root).not_to_have_class(re.compile(r"\bdark\b"))
    with page.expect_response(lambda r: r.url.endswith("/me/appearance")) as reset:
        appearance.get_by_role("button", name="Save changes").click()
    assert reset.value.json()["appearance"] == {}
    expect(appearance).to_be_hidden()
    with page.expect_response(lambda r: r.url.endswith("/me/appearance")) as dark:
        toggle.click()
    assert dark.value.json()["appearance"] == {"colorMode": "dark"}
    # Each palette has its own pattern, including when switching away from Wooden.
    for label, hue in [("Wooden", "wooden"), ("Burgundy", "burgundy"), ("Teal", "teal"),
                       ("Sky Blue", "sky"), ("Purple", "purple"), ("Emerald", "emerald")]:
        with page.expect_response(lambda r: r.url.endswith("/system/theme") and r.request.method == "PUT") as accent:
            button(label).click()
        theme = accent.value.json()["uiTheme"]
        assert theme["accentHue"] == hue and theme["colorMode"] == "light"
        expect(button(label)).to_have_attribute("aria-pressed", "true")
        expect(page.locator("html")).to_have_attribute("data-accent-hue", hue)
        expect(page.locator("html")).to_have_class(re.compile(r"\bdark\b"))
        pattern = "wood-grain.svg" if hue == "wooden" else f"accents/{hue}.svg"
        for selector in [".app-topbar", ".app-brand", ".app-nav-item[aria-current=page]",
                         ".glass-btn-primary", f"[data-swatch={hue}]"]:
            background = page.locator(selector).first.evaluate("e => getComputedStyle(e).backgroundImage")
            assert pattern in background, (hue, selector)
    page.reload()
    expect(admin).to_be_visible()
    expect(page.locator("html")).to_have_attribute("data-accent-hue", "emerald")
    assert "accents/emerald.svg" in page.locator(".app-topbar").evaluate("e => getComputedStyle(e).backgroundImage")
    expect(page.locator("html")).to_have_class(re.compile(r"\bdark\b"))
    button("Dashboard").click()
    expect(chart).to_be_visible()
    expect(toggle).to_have_attribute("title", "Switch to light mode")
    expect(root).to_have_css("--glass-blur", "9px")
    destination = page.locator(".dash-destination")
    def category_colors():
        return destination.locator(".dash-donut-row").evaluate_all("""rows => Object.fromEntries(
            rows.map(row => [row.querySelector('.dash-donut-row-label').innerText, row.querySelector('i').style.backgroundColor])
        )""")
    spending = category_colors()
    assert spending["Mobile"] != spending["Domestic LD"]
    destination.get_by_role("button", name="Calls").click()
    assert category_colors() == spending
    resize(320)
    resize(1440)

    # A failed preview must never leave previous rows or downloads active.
    button("Reports").click()
    # Both calendar presets honor the global site, even without a preview.
    locations = page.get_by_label("Global site filter")
    locations.select_option(label="Branch")
    branch = int(locations.input_value())
    panel = page.get_by_role("region", name="Scheduled reports", exact=True)
    former = panel.get_by_role("article", name="Former branch")
    expect(former).to_contain_text("Needs attention")
    expect(former).to_contain_text("site is no longer available")
    expect(former.get_by_role("button", name="Run now")).to_be_disabled()
    expect(former.get_by_role("button", name="Resume")).to_be_disabled()
    expect(former.get_by_role("button", name="History")).to_be_enabled()
    panel.get_by_role("button", name="Add schedule").click()
    form = panel.get_by_role("form", name="New schedule")
    expect(form).to_contain_text("Branch · All departments")
    # A live preview must not silently change what existing recipients will receive.
    expect(button("CSV").first).to_be_enabled()
    form.get_by_label("Report preset").select_option("current")
    form.get_by_label("Recipients").fill("finance@example.invalid")
    locations.select_option("all")
    save_schedule = form.get_by_role("button", name="Save schedule")
    accept_scope = form.get_by_role("button", name="Use updated settings")
    expect(accept_scope).to_be_visible()
    expect(save_schedule).to_be_disabled()
    accept_scope.click()
    expect(save_schedule).to_be_enabled()
    locations.select_option(label="Branch")
    expect(accept_scope).to_be_visible()
    form.get_by_label("Report preset").select_option("weekly")
    form.get_by_label("Schedule name").fill("Branch weekly")
    form.get_by_label("Format").select_option("csv")
    panel.get_by_role("button", name="Close", exact=True).click()
    locations.select_option("all")
    panel.get_by_role("button", name="Resume draft").click()
    expect(form.get_by_label("Recipients")).to_have_value("finance@example.invalid")
    expect(form.get_by_label("Format")).to_have_value("csv")
    expect(form.get_by_label("Schedule name")).to_have_value("Branch weekly")
    expect(save_schedule).to_be_disabled()
    expect(accept_scope).to_be_visible()
    resize(320)
    assert panel.evaluate("el => el.scrollWidth <= el.clientWidth")
    locations.select_option(label="Branch")
    expect(accept_scope).to_be_hidden()
    expect(save_schedule).to_be_enabled()
    assert panel.evaluate("el => el.scrollWidth <= el.clientWidth")
    # Drop the acknowledgement after the server has created the recurring schedule.
    def lose_save_receipt(route):
        assert route.fetch().status == 201
        route.fulfill(status=502, body="Gateway unavailable")
    page.route("**/reports/schedules", lose_save_receipt, times=1)
    with page.expect_request("**/reports/schedules") as first_save:
        save_schedule.click()
    expect(panel.get_by_role("alert")).to_contain_text("Save unconfirmed")
    expect(form.get_by_label("Recipients")).to_have_value("finance@example.invalid")
    form.get_by_label("Schedule name").fill("Different schedule")
    expect(save_schedule).to_be_disabled()
    form.get_by_label("Schedule name").fill("Branch weekly")
    with page.expect_request("**/reports/schedules") as created:
        form.get_by_role("button", name="Retry save").click()
    assert created.value.post_data_json["requestKey"] == first_save.value.post_data_json["requestKey"]
    assert created.value.response().status == 200 and created.value.response().json()["replayed"]
    assert created.value.post_data_json["filters"]["siteId"] == branch
    schedule = panel.get_by_role("article", name="Branch weekly")
    expect(schedule).to_contain_text("Branch · All departments")
    expect(panel.get_by_role("button", name="Add schedule")).to_be_focused()
    # Another administrator changed the recipients while this editor was open.
    schedule_id = created.value.response().json()["id"]
    schedule_api = url + "/api/v1/reports/schedules/" + str(schedule_id)
    schedule.get_by_role("button", name="Edit recipients").click()
    draft = schedule.get_by_label("Recipients", exact=True)
    draft.fill("draft@example.invalid")
    navigate("#/dashboard")
    button("Stay on page").click()
    expect(draft).to_have_value("draft@example.invalid")
    assert page.request.put(schedule_api, headers=headers, data={"recipients": "other@example.invalid"}).ok
    schedule.get_by_role("button", name="Save recipients").click()
    expect(panel.get_by_role("alert")).to_contain_text("recipients changed")
    expect(schedule.get_by_text("other@example.invalid", exact=True)).to_be_visible()
    expect(draft).to_have_value("draft@example.invalid")
    expect(schedule.get_by_role("button", name="Save recipients")).to_be_disabled()
    schedule.get_by_role("button", name="Keep my draft").click()
    expect(draft).to_have_value("draft@example.invalid")
    expect(draft).to_be_focused()
    expect(schedule.get_by_role("button", name="Save recipients")).to_be_enabled()
    schedule.get_by_role("button", name="Cancel").click()
    expect(schedule.get_by_role("button", name="Edit recipients")).to_be_focused()
    assert page.request.put(schedule_api, headers=headers, data={"recipients": "latest@example.invalid"}).ok
    schedule.get_by_role("button", name="Run now").click()
    expect(schedule.get_by_text("latest@example.invalid", exact=True)).to_be_visible()
    assert page.request.get(schedule_api + "/runs", headers=headers).json()["runs"] == []
    schedule.get_by_role("button", name="Edit recipients").click()
    expect(schedule.get_by_role("button", name="Run now")).to_be_disabled()
    address = "billing-team-with-long-alias-at-the-branch@example.invalid"
    schedule.get_by_label("Recipients", exact=True).fill(address)
    schedule.get_by_role("button", name="Save recipients").click()
    expect(schedule.get_by_text(address, exact=True)).to_be_visible()
    page.route("**/reports/catalog", lambda route: route.fulfill(
        status=503, json={"error": "Catalog offline"}), times=1)
    schedule.get_by_role("button", name="Pause", exact=True).click()
    expect(panel.get_by_role("alert")).to_contain_text("Catalog offline")
    archive = page.get_by_role("region", name="Export archive", exact=True)
    expect(archive.get_by_role("button", name="Retry archive")).to_be_visible()
    expect(archive).not_to_contain_text("No exported report files yet")
    expect(schedule.get_by_role("button", name="Run now")).to_be_disabled()
    panel.get_by_role("button", name="Retry schedules").click()
    expect(schedule.get_by_role("button", name="Resume")).to_be_enabled()
    assert page.request.put(schedule_api, headers=headers, data={"frequency": "monthly"}).ok
    with page.expect_response(schedule_api + "/run") as stale_run:
        schedule.get_by_role("button", name="Run now").click()
    assert stale_run.value.status == 409
    expect(panel.get_by_role("alert")).to_contain_text("Schedule settings changed")
    expect(schedule).to_contain_text("monthly")
    assert page.request.get(schedule_api + "/runs", headers=headers).json()["runs"] == []
    # Lose the receipt only after the real scheduler commits its export.
    def lose_run_receipt(route):
        assert route.fetch().status == 201
        route.fulfill(status=502, body="Gateway unavailable")
    page.route(schedule_api + "/run", lose_run_receipt, times=1)
    schedule.get_by_role("button", name="Run now").click()
    expect(panel.get_by_role("alert")).to_contain_text("without sending twice")
    with page.expect_response(schedule_api + "/run") as recovered:
        schedule.get_by_role("button", name="Retry run").click()
    assert recovered.value.status == 200 and recovered.value.json()["replayed"]
    assert len(page.request.get(schedule_api + "/runs", headers=headers).json()["runs"]) == 1
    expect(panel.get_by_role("status").first).to_contain_text("Export only")
    history = schedule.get_by_role("region", name="Run history")
    expect(history).to_contain_text("Export only · Mail not configured")
    expect(history).to_contain_text(address)
    history_export = history.get_by_role("button", name="Download export")
    expect(history_export).to_be_visible()
    page.route("**/reports/*/download", lambda route: route.fulfill(
        status=404, json={"error": "Report file missing"}), times=1)
    history_export.click()
    expect(history.get_by_text("Export file unavailable")).to_be_visible()
    expect(history_export).to_have_count(0)
    assert panel.evaluate("el => el.scrollWidth <= el.clientWidth")
    page.route("**/reports/schedules/*/runs", lambda route: route.fulfill(
        status=503, json={"error": "History offline"}), times=1)
    history.get_by_role("button", name="Refresh history").click()
    expect(history.get_by_role("alert")).to_contain_text("History offline")
    expect(history.get_by_role("button", name="Retry history")).to_be_focused()
    expect(history.get_by_text("No recorded runs.")).to_have_count(0)
    history.get_by_role("button", name="Retry history").click()
    expect(history).to_contain_text("Mail not configured")
    expect(history.get_by_role("button", name="Refresh history")).to_be_focused()
    schedule.get_by_role("button", name="Close history").click()
    resize(1440)
    page.route("**/reports/saved", lambda route: route.fulfill(
        status=503, json={"error": "Saved list offline"}), times=1)
    locations.select_option("all")
    expect(schedule).to_contain_text("Branch · All departments")
    expect(page.get_by_label("Open saved report")).to_be_disabled()
    button("Retry saved reports").click()
    expect(page.get_by_label("Open saved report")).to_be_enabled()

    # The job exists even if its initial download fails. Retry the same file.
    page.route("**/reports/*/download", lambda route: route.fulfill(
        status=503, json={"error": "Download offline"}), times=1)
    with page.expect_response("**/reports/generate") as generated:
        button("CSV").first.click()
    job = generated.value.json()
    expect(page.get_by_text("Export saved. Download offline")).to_be_visible()
    file_button = archive.get_by_role("button", name="Download " + job["fileName"], exact=True)
    expect(file_button).to_be_visible()
    resize(320)
    assert archive.evaluate("el => el.scrollWidth <= el.clientWidth")
    with page.expect_request("**/reports/" + str(job["jobId"]) + "/download"), page.expect_download() as transfer:
        button("Retry download").press("Enter")
    assert transfer.value.suggested_filename == job["fileName"]
    expect(button("Retry download")).to_have_count(0)
    held_download = []
    page.route("**/reports/*/download", lambda route: held_download.append(route), times=1)
    with page.expect_request("**/reports/*/download"):
        file_button.click()
    expect(file_button).to_be_disabled()
    held_download[0].fulfill(status=503, json={"error": "Archive transfer failed"})
    expect(page.get_by_text("Archive transfer failed", exact=False)).to_be_visible()
    with page.expect_download():
        file_button.press("Enter")
    expect(page.get_by_text("Archive transfer failed", exact=False)).to_have_count(0)
    # Lose the generation response after commit. A new date must not change a retry.
    pending_export = []
    page.route("**/reports/generate", lambda route: pending_export.append(route), times=1)
    with page.expect_request("**/reports/generate") as original:
        button("CSV").first.click()
    expect(page.get_by_role("status").filter(has_text="Exporting")).to_contain_text("CSV")
    committed = pending_export[0].fetch()
    assert committed.ok
    pending_export[0].fulfill(status=502, json={"error": "Response lost"})
    retry_export = button("Retry export")
    expect(retry_export).to_be_visible()
    expect(button("CSV").first).to_be_disabled()
    assert retry_export.locator("..").evaluate("el => el.scrollWidth <= el.clientWidth")
    page.get_by_label("Report end date").fill("2026-12-12")
    with page.expect_response("**/reports/generate") as replay, page.expect_download() as download:
        retry_export.press("Enter")
    assert replay.value.request.post_data_json == original.value.post_data_json
    assert replay.value.json()["replayed"] and replay.value.json()["jobId"] == committed.json()["jobId"]
    assert download.value.suggested_filename == committed.json()["fileName"]
    expect(retry_export).to_have_count(0)
    # Only the previous day has calls. Follow its bar, including after a failed drill-down.
    start_input = page.get_by_label("Report start date")
    end_input = page.get_by_label("Report end date")
    start_input.fill("2026-12-12")
    end_input.fill("2026-12-12")
    page.route("**/reports/compare", lambda route: route.fulfill(
        status=503, json={"error": "Comparison offline"}), times=1)
    page.get_by_role("button", name=re.compile("^Compare (with previous period|periods)$")).click()
    comparison = page.get_by_role("region", name="Previous period comparison")
    comparison.get_by_role("button", name="Retry comparison").click()
    expect(comparison).to_contain_text("0 vs 105")
    canvas = comparison.locator("canvas").first
    expect(canvas).to_be_visible()
    canvas.scroll_into_view_if_needed()
    # The previous series is to the right of the first category center.
    width = canvas.bounding_box()["width"]
    page.route("**/reports/compare", lambda route: route.fulfill(
        status=503, json={"error": "Records offline"}), times=1)
    with page.expect_request("**/reports/compare") as series:
        canvas.click(position={"x": 44 + (width - 58) / 4 + 19, "y": 74})
    assert series.value.post_data_json["period"] == "previous"
    comparison.get_by_role("button", name="Retry records").click()
    expect(comparison.get_by_text("Page 1 of 3")).to_be_visible()
    resize(320)
    assert comparison.evaluate("el => el.scrollWidth <= el.clientWidth")
    comparison.get_by_role("button", name="Next page").click()
    expect(comparison.get_by_text("Page 2 of 3")).to_be_visible()
    # After retention the API may return a lower page than requested.
    page.route("**/reports/compare", lambda route: route.fulfill(status=200, json={
        "items": [], "page": 2, "limit": 50, "total": 80}), times=1)
    comparison.get_by_role("button", name="Next page").click()
    expect(comparison.get_by_text("Page 2 of 2")).to_be_visible()
    expect(comparison.get_by_role("button", name="Next page")).to_be_disabled()
    page.get_by_role("button", name=re.compile("^Compare (with previous period|periods)$")).click()
    start_input.fill("")
    end_input.fill("")
    resize(1440)

    resize(1920)
    toolbar = page.get_by_role("region", name="Saved reports", exact=True)
    columns = toolbar.get_by_role("button", name=re.compile(r"^(?:Report columns|Columns) \d+"))
    expect(columns).to_be_visible()
    controls = [toolbar.get_by_label("Open saved report"), toolbar.get_by_label("Saved report name"),
                button("Save current report"), columns, button("Compare with previous period")]
    # Read all positions in the same frame while the viewport settles after resizing.
    page.wait_for_function("""items => {
        const tops = items.map(el => el.getBoundingClientRect().top)
        return items.every(el => el.isConnected && el.offsetWidth) && Math.max(...tops) - Math.min(...tops) < 1
    }""", arg=[control.element_handle() for control in controls], timeout=5000)
    columns.click()
    options = toolbar.get_by_role("group", name="Report columns")
    expect(options).to_be_visible()
    field = options.get_by_role("checkbox").first
    field.uncheck()
    expect(field).not_to_be_checked()
    field.check()
    columns.click()
    expect(options).to_be_hidden()
    resize(320)
    assert toolbar.evaluate("card => card.scrollWidth <= card.clientWidth")
    # Reconciliation tables and downloads must honor the same column projection.
    breakdown = page.get_by_role("region", name="Site trunk destination breakdown table")
    for view in ("Usage View", "Cost View"):
        page.get_by_role("tab", name=view, exact=True).click()
        columns.click()
        first_label = breakdown.locator("thead th").first
        expect(first_label).to_have_text("Site")
        assert first_label.bounding_box()["height"] < 50
        options.get_by_label("Site", exact=True).uncheck()
        options.get_by_label("Destination", exact=True).uncheck()
        columns.click()
        heading = breakdown.locator("thead th").all_text_contents()
        assert "Site" not in heading and "Destination" not in heading and heading[-1] == "Details"
        assert breakdown.locator("tbody tr").first.locator("td").count() == len(heading)
        assert breakdown.locator("tfoot td").count() == len(heading)
        with page.expect_download() as export:
            button("CSV").first.click()
        with open(export.value.path(), encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.reader(stream))
        assert rows[0] == heading[:-1]
        assert rows[-1] == breakdown.locator("tfoot td").all_text_contents()[:-1]
        with page.expect_response(lambda r: r.url.endswith("/reports/drilldown")) as detail:
            breakdown.get_by_role("button").first.press("Enter")
        assert detail.value.json()["total"] == int(rows[1][rows[0].index("Calls")])
        button("Close drill-down").click()
        resize(320)

    # Keep newer input if a save completes late, and allow restoring the saved filters.
    name = toolbar.get_by_label("Saved report name")
    # Simulate a gateway losing a successful write. Only the list should be re-read.
    def lose_write_response(route):
        assert route.fetch().ok
        route.fulfill(status=502, json={"error": "Gateway lost response"})
    name.fill("Unconfirmed layout")
    page.route("**/reports/saved", lose_write_response, times=1)
    button("Save current report").click()
    saved = toolbar.get_by_label("Open saved report")
    unconfirmed = saved.locator("option", has_text="Unconfirmed layout")
    expect(unconfirmed).to_have_count(1)
    expect(name).to_have_value("Unconfirmed layout")
    saved.select_option(label="Unconfirmed layout")
    button("Remove saved report").click()
    page.route("**/reports/saved/*", lose_write_response, times=1)
    button("Remove report").click()
    expect(unconfirmed).to_have_count(0)
    name.fill("Branch cost layout")
    pending = []
    page.route("**/reports/saved", lambda route: pending.append(route), times=1)
    with page.expect_request(lambda r: r.url.endswith("/reports/saved") and r.method == "POST"):
        button("Save current report").click()
    name.fill("New draft")
    pending[0].continue_()
    saved = toolbar.get_by_label("Open saved report")
    expect(saved).to_have_value(re.compile("[0-9]+"))
    expect(name).to_have_value("New draft")
    check_tab_feedback("Report reconciliation view", page.get_by_role("status").filter(has_text="Saved report “Branch cost layout”."))
    name.clear()
    search = page.get_by_placeholder("Ext, number, code...")
    search.fill("5559876")
    expect(saved).to_have_value("")
    saved.select_option(label="Branch cost layout")
    expect(search).to_have_value("")
    expect(breakdown.get_by_role("columnheader", name="Site", exact=True)).to_have_count(0)
    page.get_by_role("tab", name="Summary", exact=True).click()
    expect(saved).to_have_value("")
    resize(390)
    picker = page.get_by_role("combobox", name="Report catalog")
    charts = page.get_by_role("region", name="Report summary charts")
    metric = charts.get_by_label("Summary chart metric")
    metric.select_option("calls")
    group = charts.get_by_role("group", name="Calls by department")
    group.get_by_role("button").first.click()
    expect(group).to_contain_text("answered")
    picker.select_option("hourly_distribution")
    expect(charts.get_by_role("img", name="Calls by hour")).to_be_visible()
    slider = charts.get_by_role("slider")
    expect(slider).to_have_attribute("max", "23")
    slider.press("Home")
    expect(slider).to_have_value("0")
    expect(slider).to_have_attribute("aria-valuetext", "00:00 · 0")
    metric.select_option("durationSec")
    expect(charts.get_by_role("img", name="Talk time by hour")).to_be_visible()
    resize(320)
    picker.select_option("cost_by_destination")
    expect(charts.get_by_role("img", name="Summary call share by site")).to_be_visible()
    resize(390)
    saved = page.get_by_label("Open saved report")
    expect(button("Remove unavailable report Damaged template")).to_be_visible()
    expect(saved.locator("option", has_text="Damaged template")).to_have_count(0)
    saved.select_option(label="Old layout")
    expect(button("Reset columns")).to_be_visible()
    expect(button("CSV").first).to_be_disabled()
    button("Reset columns").click()
    expect(button("CSV").first).to_be_enabled()
    picker.select_option("detailed_calls")
    page.get_by_label("Report start date").fill("2026-12-10")
    more = button("Show more rows (100 of 105 shown)")
    expect(more).to_be_visible()
    expect(charts.get_by_role("group", name="Calls by trunk / route")).to_contain_text("105")
    metric.select_option("totalWithTaxCentavos")
    expect(charts.get_by_role("group", name="Total incl. VAT by trunk / route")).to_contain_text("₱1,411.20")
    charts.get_by_role("button", name=re.compile("^Expand ")).click()
    with page.expect_response(lambda r: r.url.endswith("/reports/drilldown")) as drill:
        page.get_by_role("dialog").get_by_role("button", name=re.compile("Mobile")).click()
    assert drill.value.json()["total"] == 105
    button("Close drill-down").click()
    more.click()
    expect(page.locator("main table").first.locator("tbody tr")).to_have_count(105)
    page.get_by_label("Report end date").fill("2026-12-01")
    expect(page.get_by_role("alert")).to_contain_text("Start date must be on or before end date")
    expect(charts).to_have_count(0)
    expect(button("Copy CSV")).to_be_disabled()
    expect(button("CSV").first).to_be_disabled()
    expect(button("Save current report")).to_be_disabled()
    expect(button("Inspect matching calls (105)")).to_have_count(0)
    page.get_by_label("Report end date").fill("2026-12-11")
    expect(button("Inspect matching calls (105)")).to_be_visible()
    search = page.get_by_placeholder("Ext, number, code...")
    search.fill("5559876")
    expect(button("Inspect matching calls (2)")).to_be_visible()
    search.fill("")
    expect(button("Inspect matching calls (105)")).to_be_visible()
    # Preserve the full selected range, including empty days at either end.
    picker.select_option("daily_usage")
    page.get_by_label("Report end date").fill("2026-12-12")
    expect(slider).to_have_attribute("max", "2")
    slider.press("Home")
    expect(slider).to_have_attribute("aria-valuetext", "2026-12-10 · 0")
    expect(button("Inspect calls on 2026-12-10")).to_be_disabled()
    slider.press("End")
    expect(slider).to_have_attribute("aria-valuetext", "2026-12-12 · 0")
    slider.press("ArrowLeft")
    resize(320)
    with page.expect_response(lambda r: r.url.endswith("/reports/drilldown")) as day:
        button("Inspect calls on 2026-12-11").click()
    day_filters = day.value.request.post_data_json
    assert day_filters["startDate"] == day_filters["endDate"] == "2026-12-11"
    assert day.value.json()["total"] == 105
    matching = page.get_by_role("table", name="Matching calls")
    expect(matching).to_be_visible()
    assert matching.evaluate("t => t.scrollWidth <= t.parentElement.clientWidth")
    modal = page.get_by_role("dialog")
    page.route("**/reports/drilldown", lambda route: route.fulfill(status=503, json={"error":"Calls offline"}), times=1)
    modal.get_by_role("button", name="Next", exact=True).click()
    expect(modal.get_by_role("alert")).to_contain_text("Calls offline")
    expect(matching).to_have_count(0)
    button("Retry loading calls").click()
    expect(modal).to_contain_text("Showing 26–50 of 105")
    button("Close drill-down").click()
    picker.select_option("inbound_detail")
    button("Inspect matching calls (1)").click()
    expect(matching.get_by_role("cell").nth(1)).to_contain_text("5500")
    expect(matching.get_by_role("cell").nth(3)).to_contain_text("5559876")
    matching.get_by_role("button", name="Inspect call #8102").press("Enter")
    expect(page.get_by_role("dialog", name="Call Record #8102")).to_be_visible()
    page.keyboard.press("Escape")
    expect(matching).to_be_visible()
    button("Close drill-down").click()
    picker.select_option("trunk_concurrency")
    expect(charts.get_by_role("group", name="Peak calls by controller / trunk")).to_contain_text("Primary Public SIP Trunk")
    button("Inspect matching calls (1)").click()
    expect(matching.get_by_role("button", name="Inspect call #8103")).to_be_visible()
    button("Close drill-down").click()
    resize(390)
    page.get_by_label("Report end date").fill("2026-12-11")
    picker.select_option("account_code_accounting")
    page.get_by_role("combobox", name="Direction", exact=True).select_option("OUTBOUND")
    expect(button("Inspect matching calls (1)")).to_be_enabled()
    page.get_by_role("tab", name="Cost View", exact=True).click()
    resize(320)
    route_row = button("Inspect By Trunk / Route · PBX #1 · Unmapped Trunk T001")
    expect(route_row).to_be_visible()
    assert route_row.evaluate("el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight")
    route_row.press("Enter")
    button("Open in Call Records").click()
    scope = page.get_by_text("Drill-through scope:").locator("..")
    expect(scope).to_contain_text("Carrier ₱10.00")
    assert query()["reportType"] == ["account_code_accounting"]
    assert query()["pbxId"] == ["1"] and query()["trunkKey"] == ["ID:T001"]
    page.reload()
    expect(scope).to_contain_text("PBX #1")
    expect(scope).to_contain_text("Incl. VAT ₱13.44")
    resize(1440)
    button("Clear scope").click()
    expect(scope).to_have_count(0)
    assert "reportType" not in query()

    page.route("**/accounting/chargeback?*", lambda route: route.fulfill(
        status=503, json={"error": "Chargeback offline"}), times=1)
    # Adjustment targets come from the scoped billing response, even during a directory outage.
    def directory_offline(route):
        route.fulfill(status=503, json={"error": "Directory offline"})
    page.route("**/organization", directory_offline)
    button("Call Accounting").click()
    expect(button("Retry chargeback")).to_be_visible()
    expect(button("Lock period")).to_be_disabled()
    with page.expect_response("**/accounting/chargeback?*") as loaded:
        button("Retry chargeback").click()
    period_id = loaded.value.json()["period"]["id"]
    adjustment_form = page.get_by_placeholder("-50.00").locator("xpath=ancestor::form")
    expect(adjustment_form.locator("select option")).to_contain_text(["Enterprise-wide", "IT Infrastructure"])
    page.unroute("**/organization", directory_offline)
    expect(button("Lock period")).to_be_enabled()
    bulk = page.get_by_role("heading", name="Markup change preview").locator("xpath=ancestor::section[1]")
    expect(bulk).to_contain_text("Active markups range from 18% to 20%")
    pct = bulk.get_by_label("New markup (%)")
    expect(pct).to_have_value("")
    expect(button("Apply markup")).to_be_disabled()
    pct.fill("301")
    expect(bulk.get_by_role("alert")).to_contain_text("0% to 300%")
    page.route("**/accounting/markup-preview", lambda route: route.fulfill(
        status=503, json={"error":"Preview offline"}), times=1)
    pct.fill("26")
    expect(bulk.get_by_role("alert")).to_contain_text("Preview offline")
    button("Refresh preview").click()
    expect(button("Apply 26% to Mobile")).to_be_enabled()
    page.route("**/accounting/apply-markup", lambda route: route.fulfill(
        status=409, json={"error":"Active tariff rules changed"}), times=1)
    button("Apply 26% to Mobile").click()
    markup_review = page.get_by_role("dialog", name="Review markup change")
    expect(markup_review).to_contain_text("December 2026")
    expect(markup_review).to_contain_text("across all plans")
    expect(markup_review.get_by_role("button", name="Cancel")).to_be_focused()
    resize(320)
    assert markup_review.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    page.keyboard.press("Escape")
    expect(button("Apply 26% to Mobile")).to_be_focused()
    resize(1440)
    button("Apply 26% to Mobile").click()
    with page.expect_request("**/accounting/apply-markup") as bulk_action:
        button("Confirm markup").click()
    assert bulk_action.value.post_data_json["expectedRulesRevision"]
    expect(bulk.get_by_role("alert")).to_contain_text("Active tariff rules changed")
    expect(button("Apply markup")).to_be_disabled()
    button("Refresh preview").click()
    expect(button("Apply 26% to Mobile")).to_be_enabled()
    pct.fill("")
    trends = page.get_by_role("heading", name="Call volume trends by hour & extension").locator("xpath=ancestor::section[1]")
    view_calls = trends.get_by_role("button", name="View calls")
    expect(view_calls).to_be_visible()
    expect(trends.get_by_role("img", name="Hourly calls by extension").locator("canvas")).to_be_visible()
    trends.get_by_role("button", name="By Billing").click()
    expect(trends.get_by_role("img", name="Hourly calls by billing").locator("canvas")).to_be_visible()
    trends.get_by_role("button", name="By Extension").click()
    extension_filter = trends.get_by_label("Filter trends by extension")
    first_extension = extension_filter.locator("optgroup option").first.get_attribute("value")
    extension_filter.select_option(first_extension)
    expect(trends).to_contain_text("Hourly trend filtered to")
    expect(extension_filter).to_have_value(first_extension)
    with page.expect_response(lambda r: "/accounting/volume-trends?" in r.url):
        extension_filter.select_option("")
    expect(view_calls).to_be_visible()
    resize(320)
    resize(1440)
    page.route("**/accounting/volume-trends?*", lambda route: route.fulfill(
        status=503, json={"error": "Trends unavailable"}), times=1)
    trends.get_by_role("button", name="Minutes").click()
    expect(trends.get_by_role("alert")).to_contain_text("Trends unavailable")
    expect(view_calls).to_have_count(0)
    trends.get_by_role("button", name="Retry").click()
    expect(view_calls).to_be_visible()
    page.route("**/rating/rerate", lose_write_response, times=1)
    button("Re-rate Open Period").click()
    with page.expect_request("**/rating/rerate") as lost:
        button("Re-rate period").click()
    expect(page.get_by_text("Re-rating could not be confirmed.", exact=False)).to_be_visible()
    with page.expect_response("**/rating/rerate") as retry, page.expect_response(
            lambda r: "/accounting/volume-trends?" in r.url) as reload_trends:
        button("Re-rate Open Period").click()
        confirmation = page.get_by_role("dialog", name="Re-rate December 2026?")
        expect(confirmation.get_by_role("button", name="Cancel")).to_be_focused()
        confirmation.get_by_role("button", name="Re-rate period").click()
    assert reload_trends.value.ok
    assert retry.value.request.post_data_json == lost.value.post_data_json
    assert retry.value.json()["replayed"]
    check_tab_feedback("Billing periods", page.get_by_role("status").filter(has_text="Previous re-rate confirmed"))
    expect(view_calls).to_be_visible()

    # Keep unfinished adjustments with their original period.
    amount = page.get_by_placeholder("-50.00")
    amount.fill("-15.20")
    expect(button("Lock period")).to_be_disabled()
    button("unfinished adjustment").click()
    expect(amount).to_be_focused()
    resize(320)
    assert adjustment_form.evaluate("""form => form.scrollWidth <= form.clientWidth &&
        new Set([...form.querySelectorAll('input, select, button')].map(el => el.offsetWidth)).size === 1""")
    resize(1440)
    page.get_by_role("tab", name="October 2026 (open)").click()
    expect(amount).to_have_value("")
    page.get_by_role("tab", name="December 2026 (open)").click()
    expect(amount).to_have_value("-15.20")
    button("Audit Logs").click()
    button("Stay on page").click()
    expect(amount).to_have_value("-15.20")
    add_credit = adjustment_form.get_by_role("button", name="Add", exact=True)
    reason = page.get_by_placeholder("Reason for the change")
    reason.fill(" x ")
    add_credit.click()
    expect(adjustment_form.get_by_role("alert")).to_contain_text("three characters")
    reason.fill("Smoke test credit")
    def lose_receipt(route):
        assert route.fetch().status == 201
        route.fulfill(status=502, body="Gateway unavailable")
    page.route("**/accounting/adjustments", lose_receipt, times=1)
    add_credit.click()
    expect(adjustment_form.get_by_role("alert")).to_contain_text("Retry without changing")
    expect(amount).to_have_value("-15.20")
    page.route("**/api/v1/tariffs", lambda route: route.fulfill(status=503, json={"error":"Billing offline"}), times=1)
    with page.expect_response("**/accounting/adjustments") as retry:
        add_credit.click()
    assert retry.value.json()["replayed"] is True
    expect(button("Refresh billing data")).to_be_focused()
    expect(page.get_by_role("status").filter(has_text="Adjustment already recorded")).to_be_visible()
    expect(add_credit).to_be_hidden()
    with page.expect_request("**/api/v1/tariffs") as reload_billing:
        button("Refresh billing data").click()
    assert reload_billing.value.method == "GET"
    expect(add_credit).to_be_visible()
    expect(amount).to_have_value("")

    # Invoice review must stay usable on a phone with long batch names.
    panel = page.get_by_role("region", name="Carrier invoice reconciliation")
    resize(320)
    button("Open Month").click()
    code = page.get_by_label("Billing period code (YYYY-MM)")
    expect(code).to_be_focused()
    form = code.locator("xpath=ancestor::form")
    assert form.evaluate("el => el.scrollWidth <= el.clientWidth")
    code.fill("2027-01")
    pending_period = []
    page.route("**/accounting/periods", lambda route: pending_period.append(route), times=1)
    with page.expect_request("**/accounting/periods"):
        button("Create Period").click()
    expect(button("Creating…")).to_be_disabled()
    expect(code).to_be_disabled()
    pending_period[0].fulfill(status=409, json={"error": "Period already exists"})
    expect(code).to_have_value("2027-01")
    expect(button("Create Period")).to_be_enabled()
    form.get_by_role("button", name="Cancel", exact=True).click()
    button("Upload Carrier CSV").click()
    previews = []
    page.route("**/reconciliation/preview-csv", lambda route: previews.append(route), times=1)
    with page.expect_request("**/reconciliation/preview-csv"):
        panel.locator("input[type=file]").set_input_files({
            "name": "December-2026-SIP-provider-invoice-long-label.csv", "mimeType": "text/csv",
            "buffer": (b"Timestamp,Called,Duration,Amount,Ref\n"
                       b"2026-12-01 10:00,09175550111,20,3.00,TEST_1\n"
                       b"2026-12-02 11:00,09175550222,20,4.00,TESTX1\n"
                       b"invalid,09175550223,20,5.00,SKIPPED\n"),
        })
    number = panel.get_by_label("Invoice number", exact=True)
    number.fill("Manual invoice number")
    previews[0].continue_()
    expect(button("Run Reconciliation")).to_be_visible()
    expect(number).to_have_value("Manual invoice number")
    button("Upload Carrier CSV").click()
    page.get_by_role("tab", name="October 2026 (open)").click()
    button("Stay on page").click()
    button("Upload Carrier CSV").click()
    assert panel.locator("input[type=file]").evaluate("el => el.files[0].name").startswith("December")
    expect(number).to_have_value("Manual invoice number")
    panel.get_by_placeholder("e.g. Primary SIP Provider").fill("Telephone and SIP Provider")
    button("Run Reconciliation").click()
    search_items = panel.get_by_label("Search reconciliation items")
    next_items = panel.get_by_role("button", name="Next", exact=True)
    expect(next_items).to_be_enabled()
    with page.expect_response("**/reconciliation/invoices/*/items?*") as page_two:
        next_items.press("Enter")
    assert page_two.value.ok and "expectedVersion=" in page_two.value.url
    expect(panel.get_by_role("region", name="Invoice review queue table")).to_be_focused()
    expect(panel.get_by_text(re.compile(r"^Page 2 / [0-9]+$"))).to_be_visible()
    search_items.fill("TEST_1")
    expect(panel.get_by_text("1 result", exact=True)).to_be_visible()
    expect(panel.get_by_text("Ref: TESTX1")).to_have_count(0)
    queue = panel.get_by_role("table", name="Invoice review queue")
    for element in [panel, queue.locator("..")]:
        assert element.evaluate("el => el.scrollWidth <= el.clientWidth")
    queue.get_by_role("button", name="Review").click()
    expect(queue.get_by_label("Item resolution status")).to_be_focused()
    queue.get_by_role("button", name="Cancel").click()
    expect(queue.get_by_role("button", name="Review")).to_be_focused()
    queue.get_by_role("button", name="Review").click()
    # Simulate a second reviewer editing after the queue loaded.
    item_id = queue.get_by_role("checkbox", name=re.compile("^Select reconciliation item")).get_attribute("aria-label").split()[-1]
    note = queue.get_by_label("Item resolution note")
    note.fill("Draft note")
    # A refresh triggered by a re-rate must keep the original review and its revision.
    button("Re-rate Open Period").click()
    button("Re-rate period").click()
    expect(panel).to_contain_text("The queue will refresh")
    expect(note).to_have_value("Draft note")
    expect(button("Export results as CSV")).to_be_disabled()
    assert page.request.patch(url + "/api/v1/accounting/reconciliation/items/" + item_id, headers=headers,
                              data={"resolutionStatus": "open", "resolutionNote": "Other reviewer"}).ok
    queue.get_by_role("button", name="Save").click()
    expect(panel.get_by_role("alert")).to_contain_text("queue changed")
    expect(note).to_have_value("Draft note")
    button("Discard edits and refresh queue").click()
    expect(queue).to_contain_text("Other reviewer")
    expect(panel).to_contain_text("1 CSV row was skipped")
    delete_batch = panel.get_by_role("button", name="Delete", exact=True)
    delete_batch.click()
    dialog = page.get_by_role("dialog", name="Delete invoice batch?")
    expect(dialog).to_contain_text("Manual invoice number")
    expect(dialog.get_by_role("button", name="Cancel")).to_be_focused()
    assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth")
    page.keyboard.press("Escape")
    expect(delete_batch).to_be_focused()
    delete_batch.click()
    assert page.request.patch(url + "/api/v1/accounting/reconciliation/items/" + item_id, headers=headers,
                              data={"resolutionStatus": "open", "resolutionNote": "Latest review"}).ok
    with page.expect_response("**/reconciliation/invoices/*") as stale_delete:
        dialog.get_by_role("button", name="Delete batch").click()
    assert stale_delete.value.status == 409
    expect(panel.get_by_role("alert")).to_contain_text("Invoice or review decisions changed")
    expect(queue).to_contain_text("Latest review")
    queue.get_by_role("button", name="Review").click()
    queue.get_by_label("Item resolution status").select_option("disputed")
    queue.get_by_role("button", name="Save").click()
    expect(queue.get_by_text("disputed", exact=True)).to_be_visible()
    expect(panel).to_contain_text("Saved review for item")
    expect(queue.get_by_role("button", name="Review")).to_be_focused()
    page.route("**/reconciliation/invoices/*/items?*", lambda route: route.fulfill(
        status=503, json={"error": "Queue offline"}), times=1)
    panel.get_by_label("Resolution status filter").select_option("disputed")
    expect(panel.get_by_role("alert")).to_contain_text("Queue offline")
    export_results = button("Export results as CSV")
    expect(export_results).to_be_disabled()
    button("Retry queue").click()
    expect(export_results).to_be_enabled()
    with page.expect_download() as invoice_csv:
        export_results.click()
    data = list(csv.DictReader(invoice_csv.value.path().read_text(encoding="utf-8-sig").splitlines()))
    assert [row["Carrier Ref"] for row in data] == ["TEST_1"]
    assert page.request.patch(url + "/api/v1/accounting/reconciliation/items/" + item_id, headers=headers,
                              data={"resolutionStatus": "disputed", "resolutionNote": "New decision"}).ok
    with page.expect_response("**/reconciliation/invoices/*/export.csv?*") as stale_csv:
        export_results.click()
    assert stale_csv.value.status == 409
    expect(panel.get_by_role("alert")).to_contain_text("Invoice review changed")
    expect(export_results).to_be_disabled()
    button("Refresh queue").click()
    expect(queue).to_contain_text("New decision")
    expect(export_results).to_be_enabled()
    search_items.fill("absent-ref")
    expect(panel.get_by_text("0 results", exact=True)).to_be_visible()
    expect(export_results).to_be_disabled()
    panel.get_by_role("button", name="Clear filters").click()
    expect(panel.get_by_text("Ref: TESTX1")).to_be_visible()
    panel.get_by_role("checkbox", name="Select all visible rows").check()
    expect(panel.get_by_label("Bulk resolution note")).to_be_visible()
    expect(export_results).to_be_disabled()
    expect(search_items).to_be_disabled()
    assert panel.evaluate("el => el.scrollWidth <= el.clientWidth")
    button("Clear selection").click()
    expect(search_items).to_be_enabled()
    resize(1440)

    # A new adjustment invalidates a pending review. It must not lock the period.
    button("Lock period").click()
    expect(page.get_by_text("disputed reconciliation item(s) remain", exact=False)).to_be_visible()
    expect(page.get_by_text("1 CSV row was skipped", exact=False)).to_have_count(2)
    assert page.request.post(url + "/api/v1/accounting/adjustments", headers=headers, data={
        "billingPeriodId": period_id, "amountPhp": -0.37, "reason": "Concurrent adjustment"}).ok
    with page.expect_response(f"**/accounting/periods/{period_id}/lock") as conflict:
        button("Lock period").click()
    assert conflict.value.status == 409
    expect(page.get_by_text("Billing or reconciliation changed", exact=False)).to_be_visible()
    expect(button("Lock period")).to_be_enabled()

    button("Audit Logs").click()
    events_table = page.get_by_role("table", name="Audit events")
    operators = page.get_by_label("Filter by operator")
    totals = page.get_by_role("button", name=re.compile("^Total events"))
    expect(totals).to_have_attribute("aria-pressed", "true")
    next_page = button("Next audit page")
    expect(next_page).to_be_enabled()
    with page.expect_response("**/audit-logs?*") as second_page:
        next_page.press("Enter")
    assert second_page.value.ok and "throughId=" in second_page.value.url
    expect(page.get_by_role("region", name="Audit events table")).to_be_focused()
    expect(page.get_by_text(re.compile("Showing .*Page 2 of"))).to_be_visible()
    operators.select_option("all")
    expect(totals).to_have_attribute("aria-pressed", "false")
    expect(events_table.get_by_text("Single operator event")).to_be_visible()
    expect(events_table.get_by_text("LOGIN", exact=True)).to_have_count(0)
    resize(320)
    assert events_table.evaluate("table => table.scrollWidth <= table.parentElement.clientWidth")
    expect(events_table.get_by_text("UPDATE", exact=True)).to_be_visible()
    resize(1440)
    operators.select_option("")
    page.get_by_label("Filter by module category").select_option("accounting")
    expect(page.get_by_text("Smoke test credit", exact=True)).to_be_visible()
    # A completed export must not restore the previous filter.
    pending = []
    page.route("**/audit-logs/export?*", lambda route: pending.append(route), times=1)
    with page.expect_request("**/audit-logs/export?*") as export_request:
        button("Export CSV").click()
    assert "throughId=" in export_request.value.url
    page.get_by_label("Filter by module category").select_option("auth")
    expect(page.get_by_text("LOGIN", exact=True).first).to_be_visible()
    with page.expect_download() as audit:
        pending[0].continue_()
    assert "Smoke test credit" in audit.value.path().read_text(encoding="utf-8")
    expect(button("Export CSV")).to_be_enabled()
    expect(page.get_by_text("Smoke test credit", exact=True)).to_have_count(0)
    expect(page.get_by_text("LOGIN", exact=True).first).to_be_visible()
    # A late CSV failure still gets feedback, independently of the new results.
    pending = []
    page.route("**/audit-logs/export?*", lambda route: pending.append(route), times=1)
    with page.expect_request("**/audit-logs/export?*"):
        button("Export CSV").click()
    page.get_by_label("Filter by module category").select_option("accounting")
    expect(events_table.get_by_text("Smoke test credit", exact=True)).to_be_visible()
    pending[0].fulfill(status=503, json={"error": "Archive busy"})
    expect(page.get_by_role("alert")).to_contain_text("Earlier CSV export failed. Archive busy")
    button("Dismiss export error").click()
    page.route("**/audit-logs?*", lambda route: route.fulfill(status=503, json={"error": "Try later"}), times=1)
    button("Refresh audit logs").click()
    expect(page.get_by_role("alert")).to_contain_text("Try later")
    expect(button("Export CSV")).to_be_disabled()
    button("Retry loading events").click()
    expect(events_table.get_by_text("Smoke test credit", exact=True)).to_be_visible()
    expect(button("Export CSV")).to_be_enabled()
    button("PBX Systems").click()
    port = page.get_by_label("SMDR port", exact=True)
    # Hourly coverage must be readable by keyboard and touch, including on small screens.
    matrix = page.get_by_role("region", name="Hourly SMDR coverage matrix")
    expect(matrix.get_by_role("button")).to_have_count(168)
    active_hour = matrix.locator('button[tabindex="0"]')
    expect(active_hour).to_have_count(1)
    active_hour.focus()
    page.keyboard.press("End")
    expect(active_hour).to_have_accessible_name(re.compile("23:00"))
    page.keyboard.press("ArrowDown")
    page.keyboard.press("ArrowLeft")
    expect(active_hour).to_be_focused()
    expect(active_hour).to_have_accessible_name(re.compile("22:00"))
    resize(320)
    matrix.get_by_role("button").nth(8).click()
    expect(page.locator("output").filter(has_text="08:00")).to_be_visible()
    resize(1440)

    # A pending result belongs to the controller where the test started.
    probes = []
    page.route("**/pbx/*/test", lambda route: probes.append(route), times=1)
    with page.expect_request("**/pbx/*/test") as check:
        button("Test connection").click()
    assert check.value.post_data_json["expectedRevision"]
    branch = page.get_by_role("button", name=re.compile("^Test controller"))
    branch.click()
    expect(button("Test connection")).to_be_enabled()
    probes[0].fulfill(json={"reachable":True,"latencyMs":5,"message":"Previous result"})
    expect(page.get_by_text("Previous result", exact=False)).to_have_count(0)

    # Confirm against the reviewed revision. A committed deletion followed by
    # an offline refresh must never put this form under the first controller.
    button("Remove controller").click()
    remove = page.get_by_role("dialog", name="Remove Test controller?")
    expect(remove).to_contain_text("192.0.2.10")
    page.set_viewport_size({"width":320,"height":260})
    panel = remove.locator(".ui-dialog-panel")
    expect(panel).to_have_css("overflow-y", "auto")
    delete = remove.get_by_role("button", name="Delete controller and data")
    page.route("**/api/v1/pbx/*", lambda route:route.fulfill(status=200,json={"deleted":True}),times=1)
    page.route("**/api/v1/pbx", lambda route:route.fulfill(status=503,json={"error":"Topology unavailable"}),times=1)
    with page.expect_request(lambda req: req.method == "DELETE") as removal:
        delete.click()
    assert removal.value.post_data_json["expectedRevision"]
    expect(page.get_by_role("alert")).to_contain_text("Topology unavailable")
    expect(button("Save changes")).to_have_count(0)
    resize(1440)
    button("Retry").click()
    expect(page.get_by_label("IP address or FQDN",exact=True)).to_have_value("127.0.0.1")
    expect(page.get_by_role("alert")).to_have_count(0)

    # A failed manual refresh still leaves a working form. A later retry
    # must respect edits made since that failure.
    page.route("**/api/v1/pbx", lambda route: route.fulfill(status=503, json={"error": "Refresh failed"}), times=1)
    button("Refresh").click()
    expect(page.get_by_role("alert")).to_contain_text("Refresh failed")
    port.fill("4532")
    button("Retry").click()
    button("Stay on page").click()
    expect(port).to_have_value("4532")
    button("Retry").click()
    button("Discard changes").click()
    expect(page.get_by_role("alert")).to_have_count(0)
    expect(port).to_be_enabled()

    # Same-controller clicks, refresh and concurrent edits must protect local settings.
    port.fill("4532")
    page.locator("main button[aria-pressed=true]").first.click()
    expect(port).to_have_value("4532")
    button("Refresh").click()
    button("Stay on page").click()
    expect(port).to_have_value("4532")
    page.get_by_role("button", name=re.compile("^Test controller")).click()
    button("Stay on page").click()
    expect(port).to_have_value("4532")
    pbx_path = url + "/api/v1/pbx/1"
    assert page.request.put(pbx_path, headers=headers, data={"smdrPort": 11753}).ok
    with page.expect_response(pbx_path) as stale:
        button("Save changes").click()
    assert stale.value.status == 409
    expect(page.get_by_role("alert")).to_contain_text("settings changed")
    expect(port).to_have_value("4532")
    button("Refresh").click()
    button("Discard changes").click()
    expect(port).to_have_value("11753")
    expect(page.get_by_role("alert")).to_have_count(0)
    page.get_by_role("button", name=re.compile("^Add a site")).click()
    page.get_by_placeholder("Cebu Branch").fill("My draft")
    button("Cancel").click()
    button("Stay on page").click()
    expect(page.get_by_placeholder("Cebu Branch")).to_have_value("My draft")
    button("Cancel").click()
    button("Discard changes").click()
    expect(port).to_have_value("11753")
    port.fill("")
    expect(button("Test connection")).to_be_disabled()
    button("Save changes").click()
    expect(page.get_by_role("alert")).to_contain_text("SMDR port")
    resize(320)
    button("Remove controller").click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_contain_text("call records and charges")
    expect(dialog.get_by_role("button", name="Cancel")).to_be_focused()
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    resize(1440)

    button("SMDR Inspector").click()
    discard_dialog = page.get_by_role("dialog", name="Discard unsaved changes?")
    expect(discard_dialog).to_be_visible()
    discard_dialog.get_by_role("button", name="Discard changes").click()
    check_tabs("SMDR Inspector sections")
    navigate("#/inspector?tab=quarantine")
    expect(page.get_by_role("heading", name="Quarantined SMDR Records")).to_be_visible()
    page.get_by_role("tab", name="Live Verification").click()
    expect(page.get_by_role("region", name="Live verification")).to_be_visible()
    page.get_by_role("tab", name="Import Capture").click()
    draft_capture = page.get_by_label("Fixed-width SMDR records")
    draft_capture.fill("  keep leading spaces")
    navigate("#/inspector?tab=quarantine")
    expect(page.get_by_role("heading", name="Quarantined SMDR Records")).to_be_visible()
    page.get_by_role("tab", name="Import Capture").click()
    expect(draft_capture).to_have_value("  keep leading spaces")
    button("Dashboard").click()
    button("Stay on page").click()
    expect(draft_capture).to_have_value("  keep leading spaces")
    button("Clear paste").click()
    button("Discard changes").click()
    expect(draft_capture).to_have_value("")
    page.get_by_role("tab", name="Live Verification").click()
    sites = page.get_by_label("Global site filter")
    sites.select_option(label="Branch")
    live_pbx = page.get_by_label("PBX controller", exact=True)
    expect(live_pbx).to_contain_text("Test controller")
    expect(live_pbx.locator("option")).to_have_count(2)
    live = page.get_by_role("region", name="Live verification")
    button("Pause").click()
    with page.expect_response("**/smdr/stream?*") as filtered:
        live_pbx.select_option(label="Test controller")
    assert "includeStorage=0" in filtered.value.url
    selected_id = live_pbx.input_value()
    expect(live).to_contain_text("No captures match")
    page.route("**/smdr/stream?*", lambda route: route.fulfill(
        status=503, json={"error": "Collector unavailable"}), times=1)
    button("Refresh").click()
    expect(live.get_by_role("alert")).to_contain_text("last successful update")
    def without_controller(route):
        data = route.fetch().json()
        data["controllers"] = []
        route.fulfill(json=data)
    page.route("**/smdr/stream?*", without_controller, times=1)
    button("Refresh").click()
    expect(live_pbx.locator("option:checked")).to_have_text("Unavailable controller")
    expect(live_pbx).to_have_value(selected_id)
    expect(live.get_by_role("alert")).to_have_count(0)
    def long_controller(route):
        data = route.fetch().json()
        data["controllers"][0]["name"] = "W" * 70
        route.fulfill(json=data)
    page.route("**/smdr/stream?*", long_controller, times=1)
    live_pbx.select_option("all")
    connections = live.get_by_role("list", name="Collector connections")
    expect(connections).to_contain_text("W" * 70)
    resize(320)
    assert connections.evaluate("el => el.scrollWidth <= el.clientWidth")
    resize(1440)
    page.get_by_role("tab", name="Raw vs Parsed").click()
    expect(page.get_by_text("No raw SMDR captures recorded yet.")).to_be_visible()
    page.get_by_role("tab", name="Import Capture").click()
    target = page.get_by_label("Import destination PBX")
    expect(target.locator("option:checked")).to_contain_text("Test controller")
    capture = page.get_by_label("Fixed-width SMDR records")
    mode = page.get_by_label("Year for MM/DD records")
    expect(mode).to_have_accessible_description("Future dates and ambiguous December or January dates are held for review.")
    page.get_by_text("Year for MM/DD records", exact=True).click()
    expect(mode).to_be_focused()
    # A trailing Telnet control byte is stripped by the parser. Preserve the draft on rejection.
    capture.fill(chr(255))
    with page.expect_response("**/smdr/import") as empty_capture:
        button("Parse & Import Lines").click()
    assert empty_capture.value.status == 400
    expect(page.get_by_role("alert")).to_contain_text("No SMDR records")
    expect(capture).to_have_value(chr(255))
    capture.fill("branch-fragment")
    page.route("**/smdr/import", lambda route: route.fulfill(
        status=409, json={"error": "Controller settings changed. Refresh and review the destination before importing."}), times=1)
    button("Parse & Import Lines").click()
    expect(page.get_by_role("alert")).to_contain_text("Controller settings changed")
    expect(capture).to_have_value("branch-fragment")
    button("Refresh").click()
    expect(capture).to_have_value("branch-fragment")
    with page.expect_response("**/smdr/import") as upload:
        button("Parse & Import Lines").click()
    assert len(upload.value.request.post_data_json["expectedRevision"]) == 64
    assert upload.value.request.post_data_json["siteId"] == int(sites.input_value())
    expect(capture).to_have_value("")
    page.get_by_role("tab", name=re.compile("^Quarantine")).click()
    expect(page.get_by_text("branch-fragment", exact=True)).to_be_visible()
    page.route("**/smdr/errors?*", lambda route: route.fulfill(
        status=503, json={"error": "Capture list unavailable"}), times=1)
    button("Refresh").click()
    expect(page.get_by_role("alert")).to_contain_text("Capture list unavailable")
    check_tab_feedback("SMDR Inspector sections", page.get_by_role("alert").filter(has_text="Capture list unavailable"))
    expect(button("Reprocess")).to_have_count(0)
    button("Retry").click()
    expect(page.get_by_text("branch-fragment", exact=True)).to_be_visible()
    # Refreshing the queue after a retry must invalidate its old audit.
    button("Discrepancy Audit · All sites").click()
    old_report = page.get_by_text("Billing and recovery audit · All sites · Read only")
    expect(old_report).to_be_visible()
    with page.expect_response("**/smdr/errors?*"):
        button("Reprocess").click()
    expect(old_report).to_have_count(0)

    # Import two real fixed-width exports with two shared occurrences.
    lines = subprocess.check_output([*NODE, "--input-type=module", "-e", """
        import { encodeFixedWidthRecord } from './src/server/smdr/profiles.ts';
        for (const id of ['TEST0001', 'TEST0002', 'TEST0003']) {
          console.log(encodeFixedWidthRecord('mivb_level2_207', {
            date: '12/14', start_time: '10:00:00A', duration: '0000:01:00', calling_party: '1234',
            called_party: 'T001', completion_status: 'A', dialed_digits: '09175550199', call_identifier: id,
          }));
        }
    """], cwd=ROOT, text=True).splitlines()
    for count, held in [(2, 0), (3, 2)]:
        response = page.request.post(endpoint, headers=headers, data={
            "pbxId": upload.value.request.post_data_json["pbxId"], "importYear": 2025,
            "content": "\n".join(lines[:count]),
        })
        assert response.ok and response.json()["quarantined"] == held, response.text()
    button("Refresh").click()
    repeats = button("Accept Repeat Call")
    expect(repeats).to_have_count(2)
    resize(320)
    override = page.get_by_label("Reprocess historical year scope")
    override.select_option("range")
    assert override.locator("..").evaluate("el => el.scrollWidth <= el.clientWidth")
    override.select_option("year")
    page.get_by_label("Reprocess year").fill("2024")
    page.get_by_label("Reprocess profile").select_option("mivb_standard_90")
    repeats.first.click()
    decision = page.get_by_role("dialog", name="Post a repeat call?")
    expect(decision).to_contain_text("2025")
    expect(decision.get_by_role("button", name="Cancel")).to_be_focused()
    page.keyboard.press("Escape")
    expect(repeats.first).to_be_focused()
    repeats.first.click()
    with page.expect_response("**/smdr/reprocess") as accepted:
        button("Post repeat call").click()
    payload = accepted.value.request.post_data_json
    assert len(payload["expectedRevisions"][str(payload["errorIds"][0])]) == 64
    assert payload["acceptOverlapDuplicate"] and "importYear" not in payload and "overrideProfileCode" not in payload
    assert accepted.value.json() == {"resolved": 1, "stillFailing": 0}
    expect(repeats).to_have_count(1)
    button("Dismiss Duplicate").click()
    button("Confirm dismissal").click()
    expect(page.get_by_text("Dismissed", exact=True)).to_be_visible()
    expect(repeats).to_have_count(0)
    # Delete single open quarantine record (verify Cancel focus + Escape + confirm)
    delete_buttons = page.get_by_role("button", name=re.compile("^Delete quarantine record "))
    expect(delete_buttons).to_have_count(3)
    delete_buttons.first.click()
    del_dialog = page.get_by_role("dialog", name="Delete quarantined SMDR record?")
    expect(del_dialog).to_be_visible()
    expect(del_dialog.get_by_role("button", name="Cancel")).to_be_focused()
    page.keyboard.press("Escape")
    expect(del_dialog).to_be_hidden()
    expect(delete_buttons.first).to_be_focused()
    delete_buttons.first.click()
    with page.expect_response("**/smdr/quarantine/delete") as deleted_one:
        del_dialog.get_by_role("button", name="Delete record").click()
    del_payload = deleted_one.value.request.post_data_json
    assert len(del_payload["expectedRevisions"][str(del_payload["errorIds"][0])]) == 64
    assert deleted_one.value.json()["deleted"] == 1
    expect(page.get_by_text("Deleted 1 quarantined record.")).to_be_visible()
    expect(delete_buttons).to_have_count(2)
    # Delete remaining resolved quarantine records on this page (preserves raw capture linked to billed call)
    button("Delete Page (2)").click()
    bulk_dialog = page.get_by_role("dialog", name="Delete 2 quarantined SMDR records?")
    expect(bulk_dialog).to_be_visible()
    # The server committed the deletion, but the response was lost in transit.
    def lose_deletion_response(route):
        response = route.fetch()
        assert response.ok and response.json()["deleted"] == 2
        route.fulfill(status=502, json={"error": "Gateway unavailable"})
    page.route("**/smdr/quarantine/delete", lose_deletion_response, times=1)
    with page.expect_response("**/smdr/errors?*"):
        bulk_dialog.get_by_role("button", name="Delete 2 records").click()
    expect(page.get_by_role("alert")).to_contain_text("Deletion could not be confirmed")
    expect(delete_buttons).to_have_count(0)
    expect(page.get_by_text("No quarantined SMDR records.")).to_be_visible()
    resize(1440)
    button("Show all sites").click()
    expect(sites).to_have_value("all")
    page.get_by_role("tab", name="Raw vs Parsed").click()
    expect(page.get_by_label("Inspect raw capture using profile")).to_be_visible()
    ruler = page.get_by_role("region", name="Raw capture with one-based byte ruler")
    ruler.focus()
    expect(ruler).to_be_focused()
    assert ruler.locator("[aria-hidden=true] > div").last.inner_text().startswith("1234567890")
    # A clipboard permission prompt may resolve after the operator changes rows.
    page.evaluate("""() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: () => new Promise(resolve => { window.finishCopy = resolve }) } })""")
    button("Copy Raw Line").click()
    page.locator('[data-inspector-root] button[aria-pressed="false"]').first.click()
    page.evaluate("() => window.finishCopy()")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    expect(button("Copy Raw Line")).to_be_visible()
    button("Copy Raw Line").click()
    page.evaluate("() => window.finishCopy()")
    expect(button("Copied")).to_be_visible()
    page.locator('[data-inspector-root] button[aria-pressed="false"]').first.click()
    expect(button("Copy Raw Line")).to_be_visible()
    page.evaluate("() => { delete navigator.clipboard; delete window.finishCopy }")
    resize(320)
    resize(1440)
    button("Organization").click()
    page.get_by_role("tab", name="Structure & Sites").click()
    # Site deletion requires an explicit confirmation of the directory impact.
    add_site = page.get_by_role("tabpanel", name="Structure & Sites").get_by_role("button", name="Add Site")
    add_site.click()
    site_form = page.get_by_role("form", name="Add enterprise site")
    site_form.get_by_label("Site Name").fill("Removal check")
    site_form.get_by_label("Site Code").fill("REMOVE")
    with page.expect_response("**/organization/sites") as creation:
        button("Save Site").click()
    assert creation.value.ok
    site_id = creation.value.json()["id"]
    expect(add_site).to_be_focused()
    dept = page.request.post(url + "/api/v1/organization/departments", headers=headers,
                             data={"name": "Removal team", "siteId": site_id, "costCenterCode": "REMOVE"})
    assert dept.ok
    employee = page.request.post(url + "/api/v1/organization/employees", headers=headers,
                                 data={"employeeCode": "REMOVE", "fullName": "Removal employee",
                                       "siteId": site_id, "departmentId": dept.json()["id"]})
    assert employee.ok
    page.reload()
    structure = page.get_by_role("tab", name="Structure & Sites")
    employees_tab = page.get_by_role("tab", name="Employees & Import")
    employees_tab.click()
    button("Bulk CSV Import").click()
    import_site = page.get_by_label("Import site", exact=True)
    original_site = import_site.input_value()
    import_site.select_option(str(site_id))
    expect(page.get_by_label("Import PBX")).to_be_disabled()
    button("Hide CSV Import").click()
    structure.click()
    add_site.click()
    draft_site = page.get_by_role("form", name="Add enterprise site").get_by_label("Site Name")
    expect(draft_site).to_be_focused()
    draft_site.fill("Unfinished branch")
    button("Edit site Removal check").click()
    expect(button("Keep editing")).to_be_focused()
    page.keyboard.press("Escape")
    expect(draft_site).to_have_value("Unfinished branch")
    button("Edit site Removal check").click()
    button("Discard changes").click()
    editor = page.get_by_role("form", name="Edit enterprise site")
    expect(editor.get_by_label("Site Name")).to_be_focused()
    expect(draft_site).to_have_count(0)
    resize(320)
    editor.get_by_label("Site Name").fill("My draft")
    site_path = url + "/api/v1/organization/sites/" + str(site_id)
    assert page.request.put(site_path, headers=headers, data={
        "name": "Removal check", "siteCode": "REMOVE", "homeAreaCode": "032",
        "timezone": "Asia/Manila", "syncControllers": False}).ok
    with page.expect_response(site_path) as stale_site:
        editor.get_by_role("button", name="Save Site Location").click()
    assert stale_site.value.status == 409
    expect(editor.get_by_role("alert")).to_contain_text("032")
    expect(editor.get_by_label("Site Name")).to_have_value("My draft")
    expect(editor.get_by_role("button", name="Save Site Location")).to_be_disabled()
    editor.get_by_role("button", name="Cancel").click()
    button("Discard changes").click()
    resize(1440)
    expect(button("Edit site Removal check")).to_be_focused()
    remove = button("Remove site Removal check")
    review = page.get_by_role("dialog", name="Remove Removal check?")
    path = url + "/api/v1/organization/sites/" + str(site_id)
    deletions = []
    def track_removal(request):
        if request.method == "DELETE" and request.url == path:
            deletions.append(request)
    page.on("request", track_removal)
    remove.click()
    expect(review).to_contain_text("1 department, 1 cost center and 1 employee")
    expect(review.get_by_role("button", name="Cancel")).to_be_focused()
    page.keyboard.press("Escape")
    expect(remove).to_be_focused()
    remove.click()
    review.get_by_role("button", name="Cancel").click()
    assert not deletions
    remove.click()
    # A second administrator changes the directory after we reviewed the counts.
    extra = page.request.post(url + "/api/v1/organization/employees", headers=headers,
                              data={"employeeCode": "REMOVE2", "fullName": "Another employee", "siteId": site_id,
                                    "departmentId": dept.json()["id"]})
    assert extra.ok
    with page.expect_response(path) as stale_removal:
        review.get_by_role("button", name="Remove site").click()
    assert stale_removal.value.status == 409
    expect(page.get_by_role("alert")).to_contain_text("Review the updated counts")
    expect(review).to_be_hidden()
    assert len(deletions) == 1
    deletions.clear()
    remove.click()
    expect(review).to_contain_text("1 department, 1 cost center and 2 employees")
    with page.expect_response(path) as removed:
        review.get_by_role("button", name="Remove site").click()
    assert removed.value.ok
    expect(remove).to_have_count(0)
    expect(page.get_by_role("tabpanel", name="Structure & Sites").get_by_role("button", name="Add Site")).to_be_focused()
    page.remove_listener("request", track_removal)
    assert len(deletions) == 1

    check_tab_feedback("Organization workspace tabs", page.get_by_role("status").filter(has_text="Removed site Removal check."))

    employees_tab.click()
    button("Bulk CSV Import").click()
    expect(import_site).to_have_value("")
    expect(page.get_by_text("The import destination is unavailable.", exact=False)).to_be_visible()
    import_site.select_option(original_site)
    button("Hide CSV Import").click()
    structure.click()

    # Replacing either new form must preserve its draft when canceled.
    for field, edit in [("Department name", "Edit department IT Infrastructure"),
                        ("Cost center name", "Edit cost center CC-100-IT")]:
        draft = page.get_by_label(field, exact=True)
        draft.fill("Unfinished")
        button(edit).click()
        expect(button("Keep editing")).to_be_focused()
        page.keyboard.press("Escape")
        expect(draft).to_have_value("Unfinished")
        draft.fill("")
        button(edit).click()
        expect(draft).to_be_focused()
    page.get_by_role("tab", name="Employees & Import").click()
    resize(390)
    page.get_by_label("Employee code", exact=True).fill("DRAFT")
    page.get_by_label("Employee Department").select_option("")
    button("Bulk CSV Import").click()
    rows = page.get_by_label("Paste employee rows")
    header = "employeeCode,fullName,email,department,extension"
    bad = "new01,Duplicate,,,9902"
    rows.fill(header + '\nNEW01,"Santos, Maria",,Finance,9901\n' + bad)
    button("Import Employee Rows").click()
    expect(page.get_by_text("1 imported, 1 skipped.")).to_be_visible()
    expect(rows).to_have_value(header + "\n" + bad)
    search = page.get_by_role("searchbox", name="Search employees")
    search.fill("9901")
    employee = button("Edit Santos, Maria (NEW01)")
    expect(employee).to_be_visible()
    expect(page.get_by_label("Employee code", exact=True)).to_have_value("DRAFT")
    expect(page.get_by_label("Employee Department")).to_have_value("")
    emp_table = page.get_by_role("table", name="Employee directory", exact=True)
    for width in [1440, 768, 320]:
        resize(width)
        assert emp_table.evaluate("t => t.scrollWidth <= t.parentElement.clientWidth")
    code_field = page.get_by_label("Employee code", exact=True)
    desk = page.get_by_label("Employee extension", exact=True)
    desk.fill("9901")
    expect(desk).to_have_attribute("aria-invalid", "true")
    expect(page.get_by_role("alert")).to_contain_text("belongs to Santos, Maria")
    expect(button("Add Employee")).to_be_disabled()
    employee.click()
    expect(button("Keep editing")).to_be_focused()
    page.keyboard.press("Escape")
    expect(employee).to_be_focused()
    expect(code_field).to_have_value("DRAFT")
    employee.click()
    button("Discard changes").click()
    expect(code_field).to_be_focused()
    expect(code_field).to_have_value("NEW01")
    # Discarding an individual employee edit must leave the CSV retry draft protected.
    navigate("#/dashboard")
    button("Stay on page").click()
    expect(rows).to_have_value(header + "\n" + bad)
    button("Clear rows").click()
    button("Discard changes").click()
    expect(rows).to_have_value("")
    desk.fill("9902")
    pending_moves = []
    page.route("**/organization/employees/*", lambda route: pending_moves.append(route), times=1)
    with page.expect_request("**/organization/employees/*"):
        button("Save Employee").click()
    expect(desk).to_be_disabled()
    expect(employee).to_be_disabled()
    assert pending_moves[0].request.post_data_json["expectedAssignmentId"]
    assert pending_moves[0].request.post_data_json["expectedRevision"]
    pending_moves[0].fulfill(status=409, json={"error": "Assignment changed"})
    expect(page.get_by_role("alert")).to_contain_text("Assignment changed")
    expect(desk).to_have_value("9902")
    button("Cancel Edit").click()
    button("Discard changes").click()
    # Saving an older profile must not undo a concurrent department or email edit.
    employee.click()
    name_input = page.get_by_label("Employee full name", exact=True)
    name_input.fill("My unfinished edit")
    expect(code_field).to_have_value("NEW01")
    org_url = url + "/api/v1/organization"
    org = page.request.get(org_url).json()
    person = next(e for e in org["employees"] if e["employee_code"] == "NEW01")
    employee_url = org_url + "/employees/" + str(person["id"])
    assert page.request.put(employee_url, headers=headers, data={
        "expectedRevision": person["revision"], "employeeCode": person["employee_code"],
        "fullName": person["full_name"], "departmentId": person["department_id"],
        "siteId": person["site_id"], "email": "latest@example.test",
    }).ok
    with page.expect_response(employee_url) as stale_employee:
        button("Save Employee").press("Enter")
    assert stale_employee.value.status == 409
    expect(page.get_by_role("alert")).to_contain_text("latest@example.test")
    expect(name_input).to_have_value("My unfinished edit")
    expect(button("Save Employee")).to_be_disabled()
    button("Load latest employee").press("Enter")
    button("Keep editing").press("Enter")
    expect(name_input).to_have_value("My unfinished edit")
    button("Load latest employee").press("Enter")
    button("Discard changes").press("Enter")
    expect(code_field).to_be_focused()
    expect(page.get_by_label("Employee email", exact=True)).to_have_value("latest@example.test")
    button("Cancel Edit").click()
    resize(320)
    page.get_by_role("tab", name="Extensions & History").click()
    page.get_by_role("searchbox", name="Search extensions").fill("9901")
    page.get_by_role("button", name=re.compile("^Edit extension 9901 on")).click()
    expect(page.get_by_label("Extension number", exact=True)).to_be_focused()
    expect(page.get_by_label("Assignment Effective From")).not_to_have_value("")
    page.get_by_label("Assigned Employee", exact=True).select_option("")
    expect(page.get_by_label("Assignment Effective From")).to_have_value("")
    navigate("#/dashboard")
    button("Stay on page").click()
    expect(page.get_by_label("Assigned Employee", exact=True)).to_have_value("")
    # Schedule a handoff using the shared editor without replacing today's holder.
    resize(320)
    directory = page.get_by_role("table", name="Extension directory")
    expect(directory).to_contain_text("Santos, Maria")
    assert directory.evaluate("t => t.scrollWidth <= t.parentElement.clientWidth")
    holder = page.get_by_label("Assigned Employee", exact=True)
    replacement = holder.locator("option").filter(has_text="EMP-103").first
    holder.select_option(replacement.get_attribute("value"))
    page.get_by_label("Assignment Effective From").fill("2099-07-01")
    expect(directory).not_to_contain_text("2099-07-01")
    with page.expect_response(lambda r: "/organization/extensions/" in r.url and r.request.method == "PUT") as saved:
        button("Save Extension").click()
    assert saved.value.ok and saved.value.request.post_data_json["expectedAssignmentId"]
    assert saved.value.request.post_data_json["expectedRevision"]
    expect(directory).to_contain_text("Through 2099-06-30")
    expect(directory).to_contain_text("Next · Clarissa Mendoza")
    expect(directory).to_contain_text("Santos, Maria")
    view_history = directory.get_by_role("button", name=re.compile("^View history for 9901 on"))
    page.route("**/organization/extensions/*/history", lambda route: route.fulfill(
        status=503, json={"error":"Assignments offline"}), times=1)
    view_history.click()
    history = page.get_by_role("dialog", name="Assignments for 9901")
    expect(history.get_by_role("alert")).to_contain_text("Assignments offline")
    history.get_by_role("button", name="Retry history").click()
    expect(history).to_contain_text(f"As of {org['asOf']} ({org['assignmentTimeZone']})")
    expect(history.get_by_role("listitem")).to_have_count(2)
    expect(history.get_by_role("listitem").first).to_contain_text("2099-07-01")
    expect(history.get_by_role("listitem").last).to_contain_text("Santos, Maria")
    assert history.evaluate("d => d.scrollWidth <= d.clientWidth")
    page.keyboard.press("Escape")
    expect(view_history).to_be_focused()
    resize(1440)
    expect(directory.get_by_role("cell").filter(has_text="Santos, Maria")).to_have_count(1)
    # A delayed delete confirmation must not remove a newer extension.
    directory.get_by_role("button", name=re.compile("^Delete extension 9901 on")).click()
    desk_row = next(x for x in page.request.get(org_url).json()["extensions"] if x["extension_number"] == "9901")
    desk_url = org_url + "/extensions/" + str(desk_row["id"])
    assert page.request.put(desk_url, headers=headers, data={
        "expectedRevision": desk_row["revision"], "pbxId": desk_row["pbx_id"],
        "extensionNumber": "9901", "label": "New desk label",
    }).ok
    with page.expect_response(desk_url) as stale_delete:
        directory.get_by_role("button", name="Confirm", exact=True).click()
    assert stale_delete.value.status == 409
    expect(directory).to_contain_text("New desk label")
    expect(directory.get_by_role("button", name="Confirm", exact=True)).to_have_count(0)
    expect(page.get_by_role("alert")).to_contain_text("assignment history changed")
    button("Refresh").click()
    # Mapping editors must preserve drafts through refreshes, conflicts and canceled navigation.
    page.get_by_role("tab", name="Trunks & Account Codes").click()
    resize(320)
    rerate = button("Sync & Re-rate Open Calls")
    rerate.click()
    review = page.get_by_role("dialog", name="Re-rate all open calls?")
    expect(review.get_by_role("button", name="Cancel")).to_be_focused()
    page.keyboard.press("Escape")
    expect(rerate).to_be_focused()
    pending_rerates = []
    page.route("**/rating/rerate", lambda route: pending_rerates.append(route))
    rerate.click()
    assert not pending_rerates
    with page.expect_request("**/rating/rerate"):
        review.get_by_role("button", name="Re-rate all open calls").click()
    expect(review.get_by_role("button", name="Re-rating…")).to_be_disabled()
    page.keyboard.press("Escape")
    expect(review).to_be_visible()
    assert len(pending_rerates) == 1
    sync_request = pending_rerates[0].request.post_data_json
    assert list(sync_request) == ["requestKey"] and re.fullmatch("[a-f0-9]{32}", sync_request["requestKey"])
    pending_rerates[0].fulfill(json={"rerated": 0})
    expect(review).to_be_hidden()
    expect(rerate).to_be_focused()
    page.unroute("**/rating/rerate")
    button("Edit trunk group TG1").click()
    expect(page.get_by_label("Group Code", exact=True)).to_be_focused()
    group_name = page.get_by_label("Trunk Group Name")
    group_name.fill("Unfinished name")
    expect(rerate).to_be_disabled()
    button("Edit trunk group TG2").click()
    expect(button("Keep editing")).to_be_focused()
    button("Keep editing").press("Enter")
    expect(group_name).to_have_value("Unfinished name")
    button("Cancel").click()
    button("Discard changes").click()
    button("Edit account code 1001").click()
    description = page.get_by_label("Account description", exact=True)
    description.fill("Unfinished description")
    navigate("#/dashboard")
    button("Stay on page").click()
    expect(description).to_have_value("Unfinished description")
    expect(button("Delete account code 1001")).to_be_disabled()
    org = page.request.get(org_url).json()
    code = next(a for a in org["accountCodes"] if a["code"] == "1001")
    code_url = org_url + "/account-codes/" + str(code["id"])
    assert page.request.put(code_url, headers=headers, data={
        "code": code["code"], "description": "Concurrent edit", "costCenterId": code["cost_center_id"],
        "expectedRevision": code["revision"], "billable": False,
    }).ok
    pending_mapping = []
    page.route(code_url, lambda route: pending_mapping.append(route), times=1)
    with page.expect_request(code_url):
        button("Save Code").press("Enter")
    expect(description).to_be_disabled()
    expect(button("Edit account code 2001")).to_be_disabled()
    expect(page.get_by_label("Assign trunk group for T002")).to_be_disabled()
    expect(button("Refresh")).to_be_disabled()
    assert pending_mapping[0].request.post_data_json["expectedRevision"] == code["revision"]
    with page.expect_response(code_url) as stale_code:
        pending_mapping[0].continue_()
    assert stale_code.value.status == 409
    expect(description).to_have_value("Unfinished description")
    expect(button("Save Code")).to_be_disabled()
    button("Load latest account code").click()
    button("Keep editing").press("Enter")
    expect(description).to_have_value("Unfinished description")
    button("Load latest account code").click()
    button("Discard changes").press("Enter")
    expect(page.get_by_label("Account cost center", exact=True)).to_be_focused()
    expect(description).to_have_value("Concurrent edit")
    expect(page.get_by_label("Billable to Client / Cost Center")).not_to_be_checked()
    button("Cancel Edit").click()
    resize(768)
    trunk = next(t for t in org["trunks"] if t["trunk_identifier"] == "T002")
    trunk_url = org_url + "/trunks/" + str(trunk["id"])
    assert page.request.put(trunk_url, headers=headers, data={
        "pbxId": trunk["pbx_id"], "trunkIdentifier": "T002", "trunkGroupId": trunk["trunk_group_id"],
        "description": "Updated channel", "expectedRevision": trunk["revision"],
    }).ok
    quick = page.get_by_label("Assign trunk group for T002")
    with page.expect_response(trunk_url) as stale_trunk:
        quick.select_option("")
    assert stale_trunk.value.status == 409
    expect(page.get_by_role("alert")).to_contain_text("This trunk changed")
    expect(quick).to_have_value(str(trunk["trunk_group_id"]))
    button("Edit trunk mapping T002").click()
    expect(page.get_by_label("Trunk description")).to_have_value("Updated channel")
    expect(quick).to_be_disabled()
    button("Cancel Edit").click()
    button("Refresh").click()
    resize(1440)
    # End mapping checks
    page.get_by_role("tab", name="PH Numbering & Classifier").click()
    areas = page.get_by_role("region", name="Philippine area codes")
    areas.focus()
    expect(areas).to_be_focused()
    areas.press("ArrowDown")
    page.wait_for_function("el => el.scrollTop > 0", arg=areas.element_handle(), timeout=5000)
    button("Mobile").click()
    expect(page.get_by_label("Dialed Number", exact=True)).to_have_value("8109989448018")
    expect(page.get_by_text("MOBILE", exact=True)).to_be_visible()
    page.route("**/classification/test", lambda route: route.fulfill(status=503, json={"error": "Classifier offline"}), times=1)
    button("Cebu NDD").click()
    expect(page.get_by_role("alert")).to_contain_text("Classifier offline")
    expect(page.get_by_text("MOBILE", exact=True)).to_have_count(0)
    button("Retry").click()
    expect(page.get_by_text("NDD", exact=True)).to_be_visible()
    resize(320)
    resize(1440)
    button("Tariff Plans").click()
    expect(page.get_by_role("heading", level=1)).to_have_text("Tariff Plans")
    plan_rerate = page.get_by_role("button", name=re.compile("^Re-rate .*All plans$"))
    plan_rerate.click()
    review = page.get_by_role("dialog", name=re.compile("^Re-rate "))
    expect(review).to_contain_text("all sites and all plans")
    page.keyboard.press("Escape")
    expect(plan_rerate).to_be_focused()
    # A lost refresh after a successful create must retry only the read.
    plan = page.get_by_label("Tariff plan", exact=True)
    original_plan = plan.input_value()
    button("New Plan").click()
    form = page.get_by_role("form", name="Create tariff plan")
    name = form.get_by_label("Tariff Plan Name")
    vat = form.get_by_label("Default VAT (%)")
    expect(name).to_be_focused()
    name.fill("    ")
    button("Save Tariff Plan").click()
    expect(page.get_by_role("alert")).to_contain_text("at least two")
    check_tab_feedback("Tariffs sections", page.get_by_role("alert").filter(has_text="at least two"))
    name.fill("Resilient plan")
    form.get_by_label("Description").fill("Browser test")
    vat.fill("")
    button("Save Tariff Plan").click()
    assert vat.evaluate("el => el.validity.valueMissing")
    vat.fill("0")
    resize(320)
    resize(1440)
    button("Close form").click()
    button("Dashboard").click()
    button("Stay on page").click()
    button("Resume new plan").click()
    expect(vat).to_have_value("0")
    expect(name).to_have_value("Resilient plan")
    pending_plans = []
    page.route("**/tariffs/plans", lambda route: pending_plans.append(route))
    page.route("**/api/v1/tariffs", lambda route: route.fulfill(status=503, json={"error": "Tariff refresh failed"}), times=1)
    button("Save Tariff Plan").click()
    expect(page.get_by_text("Creating tariff plan…", exact=True)).to_be_visible()
    form.evaluate("el => el.requestSubmit()")
    assert len(pending_plans) == 1
    pending_plans[0].continue_()
    expect(page.get_by_role("alert")).to_contain_text("Tariff refresh failed")
    expect(page.get_by_text(re.compile("Tariff plan created with starter"))).to_be_visible()
    button("Refresh tariff plans").click()
    expect(plan.locator("option:checked")).to_have_text("Resilient plan")
    assert len(pending_plans) == 1
    page.unroute("**/tariffs/plans")
    expect(page.get_by_label("VAT (%)")).to_have_value("0")
    table = page.get_by_role("region", name="Tariff by call classification table")
    mobile_rate = table.get_by_role("button", name="Philippine Mobile Outbound")
    mobile_rate.press("Space")
    expect(mobile_rate).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_role("heading", name="Edit Mobile tariff")).to_be_visible()
    page.get_by_role("group", name="Call classification").get_by_text("Local", exact=True).click()
    local_toggle = page.get_by_role("switch", name="Local call billing")
    expect(local_toggle).to_have_attribute("aria-checked", "false")
    local_toggle.click()
    expect(local_toggle).to_have_attribute("aria-checked", "true")
    # Another operator changes the plan while the delete dialog is open.
    button("Delete tariff plan").click()
    deletion = page.get_by_role("dialog", name="Delete “Resilient plan”?")
    expect(deletion.get_by_role("button", name="Cancel")).to_be_focused()
    resize(320)
    assert deletion.evaluate("el => el.scrollWidth <= el.clientWidth")
    resize(1440)
    endpoint = url + "/api/v1/tariffs/plans/" + plan.input_value()
    assert page.request.put(endpoint, headers=headers, data={"localCallsFree": True}).ok
    deletion.get_by_role("button", name="Delete plan").click()
    expect(page.get_by_role("alert")).to_contain_text("assignments changed")
    button("Refresh tariff plans").click()
    expect(local_toggle).to_have_attribute("aria-checked", "false")
    button("Delete tariff plan").click()
    deletion.get_by_role("button", name="Delete plan").click()
    expect(plan).to_have_value(original_plan)
    expect(plan.locator("option", has_text="Resilient plan")).to_have_count(0)

    classification = page.get_by_role("group", name="Call classification")
    page.route("**/classification/test", lambda route: route.fulfill(
        status=503, json={"error": "Classifier unavailable"}), times=1)
    page.get_by_role("tab", name="Dialing classifier").click()
    expect(page.get_by_role("alert")).to_contain_text("Classifier unavailable")
    button("Retry").click()
    expect(page.get_by_text("NDD", exact=True)).to_be_visible()
    button("Mobile").click()
    expect(page.get_by_label("Dialed number", exact=True)).to_have_value("8109989448018")
    expect(page.get_by_text("MOBILE", exact=True)).to_be_visible()

    rates = page.get_by_role("tab", name="Rates and markup")
    rates.click()
    classification.get_by_text("Local", exact=True).click()
    button("Try in simulator").click()
    result = page.get_by_role("heading", name="Result", exact=True).locator("xpath=ancestor::section[1]")
    expect(result).to_contain_text("Local calls are included")
    rates.click()
    classification.get_by_text("Mobile", exact=True).click()
    page.get_by_label("VAT (%)").fill("5")
    mobile = page.get_by_role("row").filter(has=page.get_by_role("cell", name="Mobile", exact=True))
    minute = page.get_by_role("row").filter(has=page.get_by_role("cell", name="01:00", exact=True))
    expect(mobile.get_by_role("cell").nth(4)).to_have_text("₱8.19")
    expect(minute.get_by_role("cell").last).to_have_text("₱8.19")
    page.get_by_label("Free below (s)").fill("100")
    expect(mobile.get_by_role("cell").nth(4)).to_have_text("₱0.00")
    expect(minute.get_by_role("cell").last).to_have_text("₱0.00")
    plan = page.get_by_label("Tariff plan", exact=True)
    original_plan = plan.input_value()
    button("Save tariff changes").click()
    save_modal = page.get_by_role("dialog", name="Save tariff changes")
    note = save_modal.get_by_label("Note for the history")
    note.fill("Mobile VAT update")
    save_modal.get_by_role("button", name="Close").click()
    plan.select_option(label="Alternate plan")
    expect(plan.locator("option", has_text="Unsaved")).to_have_count(1)
    button("Dashboard").click()
    button("Stay on page").click()
    expect(plan).not_to_have_value(original_plan)
    resize(320)
    assert plan.evaluate("el => el.clientWidth <= el.parentElement.clientWidth")
    resize(1440)
    button("Delete tariff plan").click()
    confirmation = page.get_by_role("dialog", name="Delete “Alternate plan”?")
    expect(confirmation).to_contain_text("Alternate plan")
    confirmation.get_by_role("button", name="Cancel").click()
    expect(confirmation).to_have_count(0)
    plan.select_option(original_plan)
    button("Save tariff changes").click()
    expect(save_modal.get_by_label("Note for the history")).to_have_value("Mobile VAT update")
    save_modal.get_by_label("Note for the history").fill("")
    save_modal.get_by_role("button", name="Close").click()
    expect(page.get_by_label("Free below (s)")).to_have_value("100")
    local_toggle.click()
    expect(local_toggle).to_have_attribute("aria-checked", "true")
    expect(page.get_by_label("VAT (%)")).to_have_value("5")
    local_toggle.click()
    expect(local_toggle).to_have_attribute("aria-checked", "false")
    page.route("**/api/v1/rating/preview", lambda route: route.fulfill(
        status=503, json={"error": "Rating preview unavailable"}), times=1)
    button("Try in simulator").click()
    expect(result.get_by_role("alert")).to_contain_text("Rating preview unavailable")
    result.get_by_role("button", name="Retry").click()
    expect(result).to_contain_text("VAT 5%")
    expect(result).to_contain_text("₱24.57")
    rates.click()
    page.get_by_label("VAT (%)").fill("10")
    page.get_by_label("Initial charge (PHP)").fill("7.50")
    page.get_by_role("tab", name="Costing simulator").click()
    expect(result).to_contain_text("VAT 5%")
    expect(result).to_contain_text("₱24.57")
    resize(320)
    button("Load updated tariff").press("Enter")
    expect(result).to_contain_text("VAT 10%")
    expect(result).to_contain_text("₱27.06")
    expect(button("Load updated tariff")).to_have_count(0)
    resize(1440)
    page.get_by_label("Free below (s)").fill("150")
    expect(result).to_contain_text("below the minimum")
    expect(result).not_to_contain_text("₱24.57")
    page.get_by_label("Initial interval (s)").fill("0")
    expect(result.get_by_role("alert")).to_contain_text("Intervals must be at least one second")
    rates.click()
    button("Save tariff changes").click()
    save_modal.get_by_role("button", name="Discard changes").click()
    expect(save_modal).to_be_hidden()
    editor = page.locator("section").filter(has=classification)
    prices = page.locator("section").filter(has_text="Price preview,")

    def check_tariff_pair():
        left, right = editor.bounding_box(), prices.bounding_box()
        assert left["x"] + left["width"] < right["x"]
        assert (left["y"], left["height"]) == (right["y"], right["height"])
        assert editor.locator("div").first.bounding_box()["height"] == prices.locator("div").first.bounding_box()["height"]
        expect(editor.get_by_role("button", name="Try in simulator")).to_have_count(0)
        expect(prices.get_by_role("button", name="Try in simulator")).to_be_visible()
        expect(prices.get_by_role("button", name="Save tariff changes")).to_be_visible()

    for category in ("Local", "NDD", "Mobile", "IDD"):
        classification.get_by_text(category, exact=True).click()
        check_tariff_pair()
    resize(390)
    assert prices.bounding_box()["y"] >= editor.bounding_box()["y"] + editor.bounding_box()["height"]
    resize(1440)
    money = editor.get_by_label("Initial charge (PHP)")
    original = money.input_value()
    assert float(original) > 0
    for invalid_amount in ("", "-2", "0.001"):
        money.fill(invalid_amount)
        money.press("Tab")
        expect(money).to_have_value(original)
    money.fill("0")
    money.press("Tab")
    expect(money).to_have_value("0.00")
    money.fill(original)
    markup = editor.get_by_label("Markup (%)")
    previous = markup.input_value()
    markup.fill("5000")
    expect(markup).to_have_attribute("aria-invalid", "true")
    markup.press("Tab")
    expect(markup).to_have_value("300")
    expect(editor.get_by_role("status").filter(has_text="Maximum is 300")).to_be_visible()
    markup.fill(previous)
    markup.press("Tab")
    button("Add country / IDD profile").click()
    template_panel = page.locator("section").filter(has_text="New IDD Country Profile Template")
    template_panel.get_by_label("Country template", exact=True).select_option("GB")
    expect(template_panel.get_by_label("Profile name", exact=True)).to_have_value("IDD United Kingdom")
    expect(template_panel.get_by_label("Prefix / Regex", exact=True)).to_have_value("^0044")
    template_panel.get_by_role("button", name="Add", exact=True).click()
    expect(page.get_by_text("New IDD Country Profile Template")).to_have_count(0)
    expect(page.get_by_label("IDD profile", exact=True)).to_have_count(0)
    expect(page.get_by_role("cell", name="IDD", exact=True)).to_have_count(2)
    expect(page.get_by_role("cell", name="IDD United Kingdom (^0044)")).to_be_visible()
    expect(page.locator("section").filter(has_text="Price preview, IDD")).to_contain_text("Save tariff changes")
    button("Save tariff changes").click()
    effective = page.get_by_label("Effective from", exact=True)
    until = page.get_by_label("Effective to (optional)", exact=True)
    effective.fill("2099-12-01")
    until.fill("2099-12-31")
    note.fill("UK rates")
    with page.expect_response(lambda r: r.url.endswith("/tariffs/versions")) as created:
        button("Save as draft").click()
    assert created.value.request.post_data_json["expectedDraftRevision"] is None
    expect(page.get_by_text("saved as draft (not active", exact=False)).to_be_visible()
    expect(save_modal).to_be_hidden()
    expect(prices).to_contain_text("IDD United Kingdom")
    history = page.get_by_role("table", name="Tariff version history")
    resize(320)
    assert history.evaluate("table => table.scrollWidth <= table.parentElement.clientWidth")
    review = button("Review draft")
    page.route("**/tariffs/impact-preview", lambda route: route.fulfill(
        status=503, json={"error":"Impact unavailable"}), times=1)
    impact_checks = []
    def record_impact(request):
        if request.url.endswith("/tariffs/impact-preview"):
            impact_checks.append(request.post_data_json)
    page.on("request", record_impact)
    review.click()
    expect(page.get_by_role("heading", name="Edit IDD tariff")).to_be_focused()
    with page.expect_response(lambda r: r.url.endswith("/tariffs/impact-preview")) as check:
        button("Save tariff changes").click()
    page.remove_listener("request", record_impact)
    assert check.value.status == 503 and len(impact_checks) == 1
    assert impact_checks[0]["effectiveFrom"] == "2099-12-01"
    expect(note).to_have_value("UK rates")
    expect(save_modal.get_by_role("alert")).to_contain_text("Impact unavailable")
    expect(button("Publish draft")).to_be_disabled()
    button("Retry price check").click()
    expect(button("Publish draft")).to_be_enabled()
    note.fill("Unsaved")
    expect(button("Publish draft")).to_be_disabled()
    save_modal.get_by_role("button", name="Close").click()
    expect(review).to_be_disabled()
    button("Save tariff changes").click()
    until.fill("2099-12-15")
    effective.fill("2099-12-03")
    button("Discard changes").click()
    expect(save_modal).to_be_hidden()
    button("Save tariff changes").click()
    expect(effective).to_have_value("2099-12-01")
    expect(until).to_have_value("2099-12-31")
    expect(note).to_have_value("UK rates")
    save_modal.get_by_role("button", name="Close").click()
    editor.get_by_label("Markup (%)").fill("32")
    button("Save tariff changes").click()
    note.fill("UK rates updated")
    with page.expect_response(lambda r: r.url.endswith("/tariffs/versions")) as updated:
        button("Update draft").click()
    assert updated.value.request.post_data_json["expectedDraftRevision"]
    assert updated.value.json()["versionId"] == created.value.json()["versionId"]
    expect(history).to_contain_text("UK rates updated")
    expect(history).to_contain_text("IDD 20–32%")
    resize(1440)
    check_tariff_pair()
    button("Save tariff changes").click()
    expect(button("Publish draft")).to_be_enabled()
    with page.expect_response(lambda r: r.url.endswith("/publish")) as published:
        button("Publish draft").click()
    assert published.value.ok and published.value.request.post_data_json["expectedDraftRevision"]
    expect(review).to_have_count(0)
    expect(history.get_by_role("row").filter(has_text="UK rates updated")).to_contain_text("Scheduled")
    expect(prices).to_contain_text("IDD United Kingdom")
    button("Save tariff changes").click()
    expect(button("Save as new version")).to_be_disabled()
    save_modal.get_by_role("button", name="Close").click()

    button("Call Records").click()
    page.get_by_role("tab", name="Unknown Account Codes").click()
    row = page.get_by_role("row").filter(has_text="TEAM")
    row.get_by_role("button", name="Add to Organization · account code TEAM", exact=True).click()
    mapping = page.get_by_role("dialog", name="Map account code TEAM")
    mapping.locator("select").first.select_option("new")
    mapping.locator('[name="code"]').fill("CENTER27")
    mapping.locator('[name="name"]').fill("Team costs")
    button("Create cost center").click()
    mapping.locator('[name="description"]').fill("Shared project")
    button("Save mapping").click()
    expect(mapping).to_be_hidden()
    expect(row).to_have_count(0)
    expect(page.get_by_role("heading", name="Unmapped account codes")).to_be_focused()
    resize(375)
    resize(1440)
    button("Help").click()
    page.get_by_label("Search help topics").fill("workspace notifications")
    expect(page.get_by_role("heading", name="Workspace notifications")).to_be_visible()
    page.route("**/auth/logout", lambda route: route.abort(), times=1)
    button("Sign out").click()
    expect(page.get_by_role("alert")).to_contain_text("could not confirm sign-out")
    expect(button("Call Records")).to_have_count(0)
    page.reload()
    expect(button("Retry sign-out")).to_be_focused()
    with page.expect_response(lambda r: r.url.endswith("/auth/logout")) as logout:
        button("Retry sign-out").click()
    assert logout.value.ok
    expect(page.get_by_placeholder("Enter username")).to_be_visible()
    page.reload()
    expect(page.get_by_placeholder("Enter username")).to_be_visible()
    assert not errors, errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--layouts", action="store_true", help="Run the light/dark responsive navigation sweep")
    args = parser.parse_args()
    if not (ROOT / "dist/index.html").exists():
        raise SystemExit("Run npm run build first.")
    with TemporaryDirectory() as directory, sync_playwright() as playwright:
        password = secrets.token_hex(16)
        env = {key: value for key, value in os.environ.items() if not key.startswith("SMDR_")}
        env.update(SMDR_DATA_DIR=directory, SMDR_SESSION_SECRET=secrets.token_hex(32),
                   SMDR_SECRETS_KEY=secrets.token_hex(32),
                   SMDR_HTTP_HOST="127.0.0.1", PORT="0", SMDR_ENABLE_SIMULATOR="false",
                   DOTENV_CONFIG_PATH=os.devnull)
        subprocess.run([*NODE, "--input-type=module", "-e", SEED], cwd=ROOT,
                       env={**env, "TEST_PASSWORD": password}, check=True)
        server = subprocess.Popen([*NODE, "scripts/start-production.ts"], cwd=ROOT,
                                  env=env, stdout=subprocess.PIPE, text=True)
        try:
            for line in server.stdout:
                if "listening on 127.0.0.1:" in line:
                    url = "http://" + line.split()[-1]
                    break
            else:
                raise RuntimeError("Local test server failed to start")
            browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
            page = browser.new_page(color_scheme="light", reduced_motion="reduce", viewport={"width": 1440, "height": 910})
            check_ui(page, url, password, args.layouts)
            browser.close()
            print("Browser smoke checks passed")
        finally:
            server.terminate()
            server.wait(timeout=10)


if __name__ == "__main__":
    main()
