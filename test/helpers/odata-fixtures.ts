/** Synthetic OData $metadata documents for the OData read tests (SAP-49): no real service. */

/** A V2 service: two entity sets, a function import SAP calls with GET and one with the other method. */
export const V2_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
 <edmx:DataServices m:DataServiceVersion="2.0">
  <Schema Namespace="ZSALES_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
   <EntityType Name="SalesOrder"><Key><PropertyRef Name="OrderId"/></Key><Property Name="OrderId" Type="Edm.String"/><Property Name="Status" Type="Edm.String"/></EntityType>
   <EntityType Name="Item"><Key><PropertyRef Name="ItemNo"/></Key><Property Name="ItemNo" Type="Edm.String"/></EntityType>
   <EntityContainer Name="ZSALES_SRV_Entities" m:IsDefaultEntityContainer="true">
    <EntitySet Name="SalesOrders" EntityType="ZSALES_SRV.SalesOrder"/>
    <EntitySet Name="Items" EntityType="ZSALES_SRV.Item"/>
    <FunctionImport Name="ReleaseOrder" ReturnType="ZSALES_SRV.SalesOrder" EntitySet="SalesOrders" m:HttpMethod="GET"><Parameter Name="OrderId" Type="Edm.String" Mode="In"/></FunctionImport>
    <FunctionImport Name="CancelOrder" ReturnType="ZSALES_SRV.SalesOrder" EntitySet="SalesOrders" m:HttpMethod="POST"/>
   </EntityContainer>
  </Schema>
 </edmx:DataServices>
</edmx:Edmx>`;

/** A V4 service: an entity set, a singleton, a bound action and function, an action import and a function import. */
export const V4_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
 <edmx:DataServices>
  <Schema Namespace="com.example.sales" xmlns="http://docs.oasis-open.org/odata/ns/edm">
   <EntityType Name="SalesOrderType"><Key><PropertyRef Name="SalesOrder"/></Key><Property Name="SalesOrder" Type="Edm.String"/></EntityType>
   <Action Name="Release" IsBound="true"><Parameter Name="_it" Type="com.example.sales.SalesOrderType"/></Action>
   <Function Name="GetTotal" IsBound="true"><Parameter Name="_it" Type="com.example.sales.SalesOrderType"/><ReturnType Type="Edm.Decimal"/></Function>
   <Action Name="SubmitAll"/>
   <Function Name="TopOrders"><ReturnType Type="Collection(com.example.sales.SalesOrderType)"/></Function>
   <EntityContainer Name="Container">
    <EntitySet Name="SalesOrder" EntityType="com.example.sales.SalesOrderType"/>
    <Singleton Name="Me" Type="com.example.sales.SalesOrderType"/>
    <ActionImport Name="SubmitAllOrders" Action="com.example.sales.SubmitAll"/>
    <FunctionImport Name="TopOrders" Function="com.example.sales.TopOrders"/>
   </EntityContainer>
  </Schema>
 </edmx:DataServices>
</edmx:Edmx>`;
