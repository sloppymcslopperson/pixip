import TestGroup from "./vendor/braindead.js"

const g = new TestGroup("Harness sample")

g.test("Test page mounts the shared test root", (asserts) => {
  asserts.is_truthy(document.querySelector("#braindead_testroot"))
})

g.test("Sample equality assertion passes", (asserts) => {
  asserts.are_equal({ harness: "braindead" }, { harness: "braindead" })
})
