import java.beans.XMLDecoder;
import java.io.InputStream;
import java.io.ObjectInputStream;
import com.thoughtworks.xstream.XStream;

class SessionStore {
  Object load(InputStream in) throws Exception {
    ObjectInputStream ois = new ObjectInputStream(in); // expect-match
    return ois.readObject();
  }

  Object fromXml(InputStream in) {
    return new XMLDecoder(in).readObject(); // expect-match
  }

  Object fromXStream(XStream xstream, String xml) {
    return xstream.fromXML(xml); // expect-match
  }
}
