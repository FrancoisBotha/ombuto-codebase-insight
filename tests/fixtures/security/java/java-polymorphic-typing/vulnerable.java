import com.fasterxml.jackson.annotation.JsonTypeInfo;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.jsontype.impl.LaissezFaireSubTypeValidator;

class Mappers {
  ObjectMapper legacy() {
    ObjectMapper m = new ObjectMapper();
    m.enableDefaultTyping(); // expect-match
    return m;
  }

  ObjectMapper open() {
    ObjectMapper m = new ObjectMapper();
    m.activateDefaultTyping(LaissezFaireSubTypeValidator.instance, ObjectMapper.DefaultTyping.NON_FINAL); // expect-match
    return m;
  }

  @JsonTypeInfo(use = JsonTypeInfo.Id.CLASS) // expect-match
  static abstract class Shape {}
}
