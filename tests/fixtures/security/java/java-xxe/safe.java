import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Document;

class XmlReader {
  Document parse(java.io.InputStream in) throws Exception {
    DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();
    dbf.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
    dbf.setXIncludeAware(false);
    return dbf.newDocumentBuilder().parse(in);
  }
}
