"""Deterministic H3X routes; no legacy remote fallback."""
import re,json
def route(text):
 q=' '.join(text.casefold().strip().rstrip('.!?').split())
 q=re.sub(r'^(?:eve[, ]+|bitte )','',q)
 if re.fullmatch(r'(?:prüfe|pruefe|überprüfe|checke|zeige) (?:bitte )?(?:den )?(?:h3x|windows)(?:[- ]status)?',q):
  names=['h3x__admin_info','h3x__telemetry','h3x__desktop_status']
  return 'zeropoint_plan',json.dumps([{'name':n,'arguments':{}} for n in names])
 if re.fullmatch(r'(?:starte |führe |fuehre )?(?:eine )?(?:systemdiagnose|system-diagnose)(?: (?:auf )?h3x)?(?: aus)?',q):
  return 'zeropoint_plan',json.dumps([{'name':'h3x__run_profile','arguments':{'profile':'system-diagnostics'}}])
 m=re.fullmatch(r'(?:diagnose(?: auftrag)?|leseauftrag):\s*(.+)',text.strip(),re.I)
 if m:return ('zeropoint_natural',m[1]) if len(m[1])<=500 else ('review','')
 return None
