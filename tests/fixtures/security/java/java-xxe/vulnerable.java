import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.stream.XMLInputFactory;
import org.w3c.dom.Document;

class XmlReader {
  Document parse(java.io.InputStream in) throws Exception {
    DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance(); // expect-match
    return dbf.newDocumentBuilder().parse(in);
  }

  Object stax(java.io.InputStream in) throws Exception {
    return XMLInputFactory.newFactory().createXMLStreamReader(in); // expect-match
  }
}
