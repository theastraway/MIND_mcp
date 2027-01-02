from mind_check import rules


def test_marker_and_color():
  m = rules.new_marker()
  assert m.startswith("haystack-") and len(m) == 17
  assert rules.pick_color() in rules.COLORS
  assert rules.memory_title(m) == f"Haystack MIND check {m}"
  assert rules.find_color_near_marker(rules.memory_content(m, "teal"), m) == "teal"


def test_find_color_ignores_other_memories():
  text = "Favorite color is crimson. ... Haystack MIND check haystack-1 says the color is jade."
  assert rules.find_color_near_marker(text, "haystack-1") == "jade"
  assert rules.find_color_near_marker("crimson only", "haystack-1") is None
  assert rules.find_color_near_marker("", "haystack-1") is None


def test_find_color_respects_window():
  text = "haystack-1 " + "x" * 500 + " teal"
  assert rules.find_color_near_marker(text, "haystack-1", window=100) is None
  assert rules.find_color_near_marker(text, "haystack-1", window=600) == "teal"


def test_extract_ids_dedupes_in_order():
  a = "644664ea-9f69-4273-aa20-e4feeba2d49f"
  b = "908f4ce2-4f80-4715-aad0-855496e240f0"
  assert rules.extract_ids(f"{a} {b} {a.upper()}") == [a, b]
  assert rules.extract_ids("") == []


def test_id_for_marker_picks_hit_with_marker():
  a = "644664ea-9f69-4273-aa20-e4feeba2d49f"
  b = "908f4ce2-4f80-4715-aad0-855496e240f0"
  text = f'[{{"id": "{a}", "title": "other"}}, {{"id": "{b}", "title": "Haystack MIND check haystack-9"}}]'
  assert rules.id_for_marker(text, "haystack-9") == b
  assert rules.id_for_marker(f"haystack-9 then {a}", "haystack-9") == a
  assert rules.id_for_marker("no ids", "haystack-9") is None


def test_evaluate():
  assert rules.evaluate("teal", "It is teal.", ["mind_query"])[0]
  assert not rules.evaluate("teal", "It is teal.", [])[0]
  assert not rules.evaluate("teal", "It is jade.", ["mind_query"])[0]
  assert not rules.evaluate("teal", "teal or jade", ["mind_query"])[0]
  assert not rules.evaluate("teal", "", ["mind_query"])[0]
