# kotlinx.serialization keeps its generated serializers via @Serializable.
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.**
-keepclassmembers class **$$serializer { *; }
-keepclasseswithmembers class ** {
    kotlinx.serialization.KSerializer serializer(...);
}
# Room entities are reflected over by the generated DAO implementations.
-keep class in.shramiksetu.supervisor.data.local.** { *; }
