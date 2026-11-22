using System.Xml;

public class XmlInput
{
    public XmlReader Reader(System.IO.Stream stream)
    {
        var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Parse }; // expect-match
        return XmlReader.Create(stream, settings);
    }

    public XmlDocument Document(string xml)
    {
        var doc = new XmlDocument { XmlResolver = new XmlUrlResolver() }; // expect-match
        doc.LoadXml(xml);
        return doc;
    }

    public void Legacy(XmlReaderSettings settings)
    {
        settings.ProhibitDtd = false; // expect-match
    }
}
