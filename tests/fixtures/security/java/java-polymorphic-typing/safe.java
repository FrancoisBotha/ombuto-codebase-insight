import com.fasterxml.jackson.annotation.JsonSubTypes;
import com.fasterxml.jackson.annotation.JsonTypeInfo;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.jsontype.BasicPolymorphicTypeValidator;

class Mappers {
  ObjectMapper strict() {
    ObjectMapper m = new ObjectMapper();
    m.activateDefaultTyping(BasicPolymorphicTypeValidator.builder().allowIfSubType("com.example.").build());
    return m;
  }

  @JsonTypeInfo(use = JsonTypeInfo.Id.NAME)
  @JsonSubTypes({ @JsonSubTypes.Type(value = Circle.class, name = "circle") })
  static abstract class Shape {}

  static class Circle extends Shape {}
}
