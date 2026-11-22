# Safe counterpart for py-xxe: defusedxml, a constant bundled file, and json.
import json
import xml.etree.ElementTree as ET

import defusedxml.ElementTree as DET
from defusedxml import minidom


def upload(data, text):
    tree = DET.fromstring(data)
    doc = minidom.parseString(text)
    config = ET.parse("config/defaults.xml")
    return tree, doc, config, json.loads(text)
